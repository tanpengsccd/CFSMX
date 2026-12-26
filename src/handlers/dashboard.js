import { isolateShield, shieldConfig, shieldMetadata } from '../services/surgeShield.js';
import { checkAuth, hasAppPasswordAccess, simpleAuthResponse } from '../middleware/auth.js';
import { getDashboardLatencyHistory, getLatestMetrics, getLatestMetricsForAllServers } from '../database/schema.js';
import { getAllServers, getServerRevision, getDashboardServer, getLatestMetricsCache } from '../utils/cache.js';
import { mergeMetricsIntoServer, coerceNumericMetricFields } from '../utils/metrics.js';
import { normalizeBooleanSetting, normalizeDisplayMode, normalizeLongHistoryPoints } from '../utils/settings.js';
import {
  encodeGuestHiddenMask,
  normalizeGuestHiddenMetrics,
  pruneDashboardForGuest,
  pruneServerForGuest,
  serializeGuestHiddenMetrics
} from '../shared/guestHiddenMetrics.js';
import { createSuccessResponse, createBadRequestResponse, createNotFoundResponse } from '../utils/errors.js';
import {
  cacheLatestReportUpdate,
  getLatestReportSampleTimestamp,
  getWorkerLatestReportUpdates
} from '../utils/latestReportCache.js';
import { markFrontendRealtimeActive } from '../utils/realtimeBroadcastGate.js';
import {
  DASHBOARD_LATENCY_WINDOW_HOURS,
  DASHBOARD_LATENCY_WINDOW_POINTS,
  DASHBOARD_LATEST_REPORT_ID_CHUNK_SIZE,
  DASHBOARD_LATEST_REPORT_MAX_SAMPLES_PER_SERVER,
  DASHBOARD_LATEST_REPORT_MAX_TOTAL_SAMPLES,
  LATEST_REPORT_CACHE_MAX_SERVERS
} from '../utils/config.js';

const PROBE_FIELDS = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'];

// 仅投影公开展示项，不能把整个外观配置或第三方主题选项带入仪表盘。
function buildPublicDisplayConfig(sys) {
  const rawCount = sys.theme_options?.three_net_panel_count;
  const count = typeof rawCount === 'string' && rawCount.trim() ? Number(rawCount) : rawCount;
  const guestHidden = normalizeGuestHiddenMetrics(sys.guest_hidden_metrics);
  return {
    show_price: normalizeBooleanSetting(sys.show_price) === 'true',
    show_expire: normalizeBooleanSetting(sys.show_expire) === 'true',
    show_tf: normalizeBooleanSetting(sys.show_tf) === 'true',
    show_three_net_details: normalizeBooleanSetting(sys.show_three_net_details) === 'true',
    ...(guestHidden.length ? { guest_hidden_metrics: guestHidden } : {}),
    custom_ct_name: sys.custom_ct_name || '电信',
    custom_cu_name: sys.custom_cu_name || '联通',
    custom_cm_name: sys.custom_cm_name || '移动',
    custom_bd_name: sys.custom_bd_name || 'BGP',
    node_1_name: sys.node_1_name || 'Node 1',
    node_2_name: sys.node_2_name || 'Node 2',
    node_3_name: sys.node_3_name || 'Node 3',
    node_4_name: sys.node_4_name || 'Node 4',
    display_mode: normalizeDisplayMode(sys.display_mode),
    three_net_panel_count: Number.isInteger(count) && count >= 0 && count <= 8 ? count : 3,
    long_history_points: Number(normalizeLongHistoryPoints(sys.long_history_points)),
    latency_window: {
      points: DASHBOARD_LATENCY_WINDOW_POINTS,
      hours: DASHBOARD_LATENCY_WINDOW_HOURS
    }
  };
}

// 仅 /api/history/all 沿用原有裁剪。列表和单机都保留当前测量的原始配对，包括双 null。
export function omitNullLossProbeFields(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const result = { ...item };
  for (const field of PROBE_FIELDS) {
    if (result[`loss_${field}`] === null) {
      delete result[`loss_${field}`];
      delete result[`ping_${field}`];
    }
  }
  return result;
}

function createEmptyLatencyWindow() {
  return { ping: [], loss: [] };
}

function toPublicIpReachability(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return normalized && normalized !== '0' && normalized !== 'false' ? '1' : '0';
}

function toRealIpAddress(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (lower === '0' || lower === '1' || lower === 'false' || lower === 'true') return '';
  return raw;
}

function normalizePublicIpFields(item, ensureFields = true, { includeRealIp = false } = {}) {
  const rawV4 = item.ip_v4;
  const rawV6 = item.ip_v6;
  if (ensureFields || Object.prototype.hasOwnProperty.call(item, 'ip_v4')) {
    item.ip_v4 = toPublicIpReachability(rawV4);
  }
  if (ensureFields || Object.prototype.hasOwnProperty.call(item, 'ip_v6')) {
    item.ip_v6 = toPublicIpReachability(rawV6);
  }
  if (includeRealIp) {
    const v4Addr = toRealIpAddress(rawV4);
    const v6Addr = toRealIpAddress(rawV6);
    if (v4Addr) item.ip_v4_address = v4Addr;
    if (v6Addr) item.ip_v6_address = v6Addr;
  } else {
    delete item.ip_v4_address;
    delete item.ip_v6_address;
  }
  for (const field of ['data', 'payload', 'metrics']) {
    if (item[field] && typeof item[field] === 'object' && !Array.isArray(item[field])) {
      item[field] = normalizePublicIpFields({ ...item[field] }, false, { includeRealIp });
    }
  }
  return item;
}

function withoutPrivateServerFields(server, { includeRealIp = false } = {}) {
  const item = { ...server };
  delete item.bandwidth;
  delete item.note;
  delete item.auto_update;
  return normalizePublicIpFields(item, true, { includeRealIp });
}

function normalizeLatestReportSample(sample) {
  if (!sample || typeof sample !== 'object') return null;
  const data = sample?.data || sample?.payload || sample?.metrics;
  if (!data || typeof data !== 'object') return null;

  const publicData = coerceNumericMetricFields(normalizePublicIpFields({ ...data }, false));
  const ts = sample.ts ?? sample.timestamp;
  return ts === undefined ? { data: publicData } : { ts, data: publicData };
}

function normalizeLatestReportUpdate(update, maxSamples = DASHBOARD_LATEST_REPORT_MAX_SAMPLES_PER_SERVER) {
  if (!update || typeof update !== 'object' || !Array.isArray(update.samples)) return null;

  const limit = Number.isInteger(maxSamples) && maxSamples > 0
    ? maxSamples
    : DASHBOARD_LATEST_REPORT_MAX_SAMPLES_PER_SERVER;
  const rawSamples = update.samples.length > limit
    ? update.samples.slice(-limit)
    : update.samples;
  const samples = rawSamples
    .map(normalizeLatestReportSample)
    .filter(Boolean);
  if (samples.length === 0) return null;

  return {
    ...update,
    samples
  };
}

function attachLatencyHistoryToServers(servers, latencyHistory) {
  for (const server of servers || []) {
    const window = latencyHistory?.get(String(server.id)) || createEmptyLatencyWindow();
    server.ping = window.ping;
    server.loss = window.loss;
  }
}

async function getDurableRealtimeState(env, serverIds, sys) {
  const empty = { ok: false, latestReportUpdates: [] };
  if (!env.METRICS_BROADCASTER || !Array.isArray(serverIds) || serverIds.length === 0) {
    return { ok: true, latestReportUpdates: [] };
  }

  try {
    const id = env.METRICS_BROADCASTER.idFromName('global');
    const stub = env.METRICS_BROADCASTER.get(id);
    const updates = [];
    let allOk = true;

    for (let offset = 0; offset < serverIds.length; offset += DASHBOARD_LATEST_REPORT_ID_CHUNK_SIZE) {
      const chunk = serverIds.slice(offset, offset + DASHBOARD_LATEST_REPORT_ID_CHUNK_SIZE);
      const response = await stub.fetch('http://internal/latest-report-updates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverIds: chunk,
          cfg: shieldConfig(sys),
          guestHiddenMask: encodeGuestHiddenMask(sys?.guest_hidden_metrics)
        })
      });
      if (!response.ok) {
        allOk = false;
        continue;
      }
      const data = await response.json();
      isolateShield(env).observe(data);
      if (Array.isArray(data?.updates)) {
        for (const item of data.updates) {
          if (item && typeof item === 'object' && item.serverId && Array.isArray(item.samples)) {
            updates.push(item);
          }
        }
      }
    }

    return { ok: allOk, latestReportUpdates: updates };
  } catch (e) {
    console.warn('[Dashboard] Failed to read realtime state:', e?.message || e);
    return empty;
  }
}

function resolvePerServerSampleLimit(serverCount) {
  const count = Math.max(1, Number(serverCount) || 1);
  return Math.max(
    1,
    Math.min(
      DASHBOARD_LATEST_REPORT_MAX_SAMPLES_PER_SERVER,
      Math.floor(DASHBOARD_LATEST_REPORT_MAX_TOTAL_SAMPLES / count)
    )
  );
}

function mergeLatestReportUpdates(serverIds, durableUpdates, workerUpdates, maxSamplesPerServer = resolvePerServerSampleLimit(serverIds.length)) {
  const merged = new Map();

  for (const update of durableUpdates || []) {
    if (!update || typeof update !== 'object' || !update.serverId || !Array.isArray(update.samples)) continue;
    merged.set(String(update.serverId), update);
  }

  // Worker 缓存后合并：样本更新时取更新的一包；同一包优先使用更准确的 Worker 接收时间。
  for (const update of workerUpdates || []) {
    if (!update || typeof update !== 'object' || !update.serverId || !Array.isArray(update.samples)) continue;
    const serverId = String(update.serverId);
    const existing = merged.get(serverId);
    if (!existing || getLatestReportSampleTimestamp(update) >= getLatestReportSampleTimestamp(existing)) {
      merged.set(serverId, update);
    }
  }

  const now = Date.now();
  return serverIds.map(serverId => merged.get(String(serverId)))
    .filter(Boolean)
    .map(update => normalizeLatestReportUpdate({
      ...update,
      reportAgeMs: Math.max(0, now - Number(update.reportTs || now))
    }, maxSamplesPerServer))
    .filter(Boolean);
}

// Isolate-local short-lived cache of resolved plain realtime update objects only.
// Never store or share in-flight DO/fetch Promises across Worker requests: Cloudflare Workers
// forbids awaiting another request's I/O context and a rejected shared Promise would poison the isolate.
const realtimeReads = new WeakMap();
let fallbackRealtimeEntries = null;

function getRealtimeEntriesStore(binding) {
  if (binding && (typeof binding === 'object' || typeof binding === 'function')) {
    try {
      let entries = realtimeReads.get(binding);
      if (!entries) {
        entries = new Map();
        realtimeReads.set(binding, entries);
      }
      return entries;
    } catch (_) {
      // Fall through to isolate-local Map if host binding is not a valid WeakMap key.
    }
  }
  if (!fallbackRealtimeEntries) fallbackRealtimeEntries = new Map();
  return fallbackRealtimeEntries;
}

async function readRealtimeUpdates(env, ids, sys) {
  const binding = env?.METRICS_BROADCASTER;
  if (!binding) return [];
  const entries = getRealtimeEntriesStore(binding);
  const now = Date.now();
  const missingIds = [];
  const resolved = new Map();

  for (const id of ids) {
    const entry = entries.get(id);
    if (entry && entry.expires > now) {
      if (entry.update) resolved.set(id, entry.update);
      continue;
    }
    if (entry) entries.delete(id);
    missingIds.push(id);
  }

  if (missingIds.length) {
    try {
      const { ok, latestReportUpdates } = await getDurableRealtimeState(env, missingIds, sys);
      const updates = new Map();
      for (const update of latestReportUpdates) {
        if (update && typeof update === 'object' && update.serverId) {
          updates.set(String(update.serverId), update);
        }
      }
      const expires = Date.now() + 3000;
      for (const id of missingIds) {
        const update = updates.get(id);
        if (update) resolved.set(id, update);
        if (ok) {
          entries.delete(id);
          entries.set(id, { update, expires });
          while (entries.size > LATEST_REPORT_CACHE_MAX_SERVERS) {
            entries.delete(entries.keys().next().value);
          }
        }
      }
    } catch (e) {
      console.warn('[Dashboard] Failed to merge realtime updates:', e?.message || e);
    }
  }

  return ids.map(id => resolved.get(id)).filter(Boolean);
}

async function getRealtimeStateForServers(env, serverIds, sys) {
  const normalizedServerIds = Array.from(new Set(
    (Array.isArray(serverIds) ? serverIds : [])
      .map(serverId => String(serverId || '').trim())
      .filter(Boolean)
  ));
  if (normalizedServerIds.length === 0) {
    return { latestReportUpdates: [] };
  }

  try {
    const durableLatestReportUpdates = await readRealtimeUpdates(env, normalizedServerIds, sys);

    // DO 命中后反向预热当前 Worker isolate，降低随后 DO 休眠造成的空缓存概率。
    for (const update of durableLatestReportUpdates) {
      if (update && typeof update === 'object' && update.serverId && Array.isArray(update.samples)) {
        cacheLatestReportUpdate(update.serverId, update.samples, update.reportTs);
      }
    }

    return {
      latestReportUpdates: mergeLatestReportUpdates(
        normalizedServerIds,
        durableLatestReportUpdates,
        getWorkerLatestReportUpdates(normalizedServerIds),
        resolvePerServerSampleLimit(normalizedServerIds.length)
      )
    };
  } catch (e) {
    console.warn('[Dashboard] Realtime state unavailable, falling back to D1 metrics:', e?.message || e);
    return { latestReportUpdates: [] };
  }
}

export async function handleServerAPI(request, env, sys, access = {}) {
  const isLoggedIn = access.visitorOnly ? false : (access.admin ?? await checkAuth(request, env, sys));
  // App 口令只放宽可见范围（私有站点、隐藏服务器），与登录态等价，不涉及管理操作；游客专用域强制匿名。
  const canViewPrivate = access.visitorOnly ? false : (access.authenticated || isLoggedIn || hasAppPasswordAccess(request, sys));
  
  if (sys.is_public !== 'true' && !canViewPrivate) {
    return simpleAuthResponse();
  }
  const url = new URL(request.url);
  const id = url.searchParams.get('id');
  
  if (!id) return createBadRequestResponse('Missing ID');
  if (!canViewPrivate && access.shield) return staticResponse(env, sys, access.shield, id);
  markFrontendRealtimeActive();
  
  const server = await getDashboardServer(env.DB, id, canViewPrivate);
  if (!server) return createNotFoundResponse('Server not found');
  
  const { cache, time, ttl } = getLatestMetricsCache();
  const [latestMetrics, realtimeState] = await Promise.all([
    cache && Date.now() - time < ttl && cache.has(id) ? cache.get(id) : getLatestMetrics(env.DB, id, server),
    getRealtimeStateForServers(env, [id], sys)
  ]);
  const shield = !canViewPrivate && shieldMetadata(shieldConfig(sys), isolateShield(env).state);
  if (shield) return staticResponse(env, sys, shield, id);
  mergeMetricsIntoServer(server, latestMetrics);
  server.latestReportUpdates = realtimeState.latestReportUpdates;
  server.sysConfig = buildPublicDisplayConfig(sys);

  const exemptGuestPrune = !access.visitorOnly && isLoggedIn;
  const payload = withoutPrivateServerFields(server, { includeRealIp: exemptGuestPrune });
  return createSuccessResponse(
    exemptGuestPrune ? payload : pruneServerForGuest(payload, sys.guest_hidden_metrics)
  );
}

export async function handleServersAPI(request, env, sys, access = {}) {
  const isLoggedIn = access.visitorOnly ? false : (access.admin ?? await checkAuth(request, env, sys));
  const canViewPrivate = access.visitorOnly ? false : (access.authenticated || isLoggedIn || hasAppPasswordAccess(request, sys));
  
  if (sys.is_public !== 'true' && !canViewPrivate) {
    return simpleAuthResponse();
  }
  if (!canViewPrivate && access.shield) return staticResponse(env, sys, access.shield);
  markFrontendRealtimeActive();
  const exemptGuestPrune = !access.visitorOnly && isLoggedIn;
  const data = await buildDashboard(env, sys, canViewPrivate, exemptGuestPrune, false);
  const shield = !canViewPrivate && shieldMetadata(shieldConfig(sys), isolateShield(env).state);
  return shield ? staticResponse(env, sys, shield) : createSuccessResponse(data);
}

// Only build from the public projection. Never seed this with an authenticated
// result or a live sample. Query strings and unknown IDs cannot create entries.
async function staticResponse(env, sys, shield, id) {
  const local = isolateShield(env);
  const permanent = shield.reason === 'always_static';
  const guestPolicyKey = serializeGuestHiddenMetrics(sys?.guest_hidden_metrics);
  let snapshot = local.snapshot;
  const startBuild = () => {
    const next = {
      permanent,
      ttl: shield.snapshotTtlSec,
      revision: getServerRevision(),
      guestPolicyKey,
      expires: Infinity,
      data: null
    };
    local.snapshot = next;
    next.loading = buildDashboard(env, sys, false, false, true, false, { skipLatency: !permanent }).then(data => {
      next.data = data;
      next.expires = Date.now() + next.ttl * 1000;
      next.byId = new Map(data.servers.map(server => [server.id, server]));
      return data;
    }).catch(error => {
      next.expires = 0;
      if (local.snapshot === next) local.snapshot = null;
      throw error;
    }).finally(() => {
      delete next.loading;
    });
    return next;
  };
  if (!snapshot || snapshot.permanent !== permanent || snapshot.expires <= Date.now() || snapshot.revision !== getServerRevision() ||
      snapshot.ttl !== shield.snapshotTtlSec || snapshot.guestPolicyKey !== guestPolicyKey) {
    snapshot = startBuild();
  }
  let data;
  if (snapshot.data && !snapshot.loading) {
    data = snapshot.data;
  } else {
    try {
      data = await snapshot.loading;
    } catch (_) {
      // Recover inside the current request's own I/O context if a shared in-flight build failed or crossed contexts.
      const fresh = startBuild();
      snapshot = fresh;
      data = await fresh.loading;
    }
  }
  const headers = { 'Cache-Control': 'private, no-store' };
  if (!id) return createSuccessResponse({ ...data, shield }, headers);
  const server = snapshot.byId?.get(id);
  if (!server) return createNotFoundResponse();
  return createSuccessResponse({ ...server, sysConfig: data.sysConfig, latestReportUpdates: [], shield }, headers);
}

export async function buildDashboard(env, sys, canViewPrivate, isLoggedIn, frozen, snapshot = false, { skipLatency = frozen } = {}) {
  // 公开发布必须重新确认可见性，D1 故障时禁止使用旧列表。
  const rows = snapshot
    ? (await env.DB.prepare("SELECT * FROM servers WHERE is_hidden = '0' ORDER BY sort_order ASC").all()).results
    : await getAllServers(env.DB, canViewPrivate);
  const results = rows.map(s => withoutPrivateServerFields(s, { includeRealIp: isLoggedIn }));
  const sysConfig = buildPublicDisplayConfig(sys);
  const guestHidden = normalizeGuestHiddenMetrics(sys?.guest_hidden_metrics);
  const hideProbesForGuest = !isLoggedIn && guestHidden.includes('probes');

  const serverIds = results.map(server => server.id).filter(Boolean);
  const [metricsSource, realtimeState, latencyHistory] = await Promise.all([
    getLatestMetricsForAllServers(env.DB, frozen || snapshot ? { servers: results } : {}),
    frozen ? { latestReportUpdates: [] } : getRealtimeStateForServers(env, serverIds, sys),
    !skipLatency && !hideProbesForGuest && (frozen || snapshot || sysConfig.show_three_net_details)
      ? getDashboardLatencyHistory(env.DB, results)
      : Promise.resolve(new Map())
  ]);
  const latestMetricsMap = snapshot ? new Map(metricsSource) : metricsSource;
  attachLatencyHistoryToServers(results, latencyHistory);
  if (snapshot) {
    for (const update of realtimeState.latestReportUpdates) {
      const time = sample => getLatestReportSampleTimestamp({ samples: [sample] });
      const sample = update.samples.reduce((a, b) => time(a) > time(b) ? a : b);
      const timestamp = time(sample) || Number(update.reportTs);
      const old = latestMetricsMap.get(update.serverId);
      if (timestamp >= (old?.timestamp || 0)) {
        latestMetricsMap.set(update.serverId, { ...old, ...sample.data, timestamp });
      }
    }
  }
  
  const now = Date.now();
  let globalOnline = 0;
  let globalSpeedIn = 0, globalSpeedOut = 0, globalNetTx = 0, globalNetRx = 0;
  const regionStats = {};
  
  for (const server of results) {
    const latestMetrics = latestMetricsMap.get(server.id);
    
    let isOnline = false;
    
    if (latestMetrics) {
      isOnline = (now - latestMetrics.timestamp) < 300000;
      mergeMetricsIntoServer(server, latestMetrics);
    }
    normalizePublicIpFields(server, true, { includeRealIp: isLoggedIn });
    
    if (isOnline) {
      globalOnline++;
      globalSpeedIn += parseFloat(server.net_in_speed) || 0;
      globalSpeedOut += parseFloat(server.net_out_speed) || 0;
    }
    
    globalNetRx += parseFloat(server.net_rx || 0);
    globalNetTx += parseFloat(server.net_tx || 0);
    
    let cCode = String(server.region || '').toUpperCase();
    if (cCode !== '') {
      regionStats[cCode] = (regionStats[cCode] || 0) + 1;
    }
  }
  
  const globalOffline = results.length - globalOnline;

  const data = {
    servers: results,
    latestReportUpdates: realtimeState.latestReportUpdates,
    stats: {
      total: results.length,
      online: globalOnline,
      offline: globalOffline,
      globalSpeedIn,
      globalSpeedOut,
      globalNetTx,
      globalNetRx
    },
    regionStats,
    sysConfig
  };

  return isLoggedIn ? data : pruneDashboardForGuest(data, guestHidden);
}
