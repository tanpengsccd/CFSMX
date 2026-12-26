import { readStaticStatus, saveStaticStatus, boundPublisher } from './staticBinding.js';
export { readStaticStatus, saveStaticStatus };
import { pushArchive } from './latencyArchive.js';
import { buildDashboard, omitNullLossProbeFields } from '../handlers/dashboard.js';
import { injectAppearanceSettings } from '../handlers/frontend.js';
import { getShardHistory } from '../database/schema.js';
import {
  HISTORY_ALL_QUERY_COLUMNS,
  NUMERIC_METRIC_FIELDS,
  PROBE_METRIC_FIELDS,
} from '../utils/historyFields.js';
import { CURRENT_VERSION } from '../utils/config.js';
import { loadAppearanceOptions } from '../utils/settings.js';
import {
  fail,
  STATIC_VISITOR_DEFAULTS,
  estimateStaticWrites,
  STATIC_HISTORY_SHARD_SIZE,
} from '../shared/staticVisitor.js';
import { createStaticPublisher } from './staticPublisher.js';
import {
  normalizeGuestHiddenMetrics,
  pruneHistoryRowForGuest,
  pruneServerForGuest,
  serializeGuestHiddenMetrics
} from '../shared/guestHiddenMetrics.js';

const publicFields = new Set([
  ...NUMERIC_METRIC_FIELDS,
  ...PROBE_METRIC_FIELDS,
  ...'id name server_group region tags price billing_cycle auto_renewal currency expire_date traffic_limit traffic_calc_type reset_day report_interval sort_order timestamp last_updated ip_v4 ip_v6 load_avg cpu_info gpu_info arch os kernel_version agent_version uptime disk ping loss'.split(
    ' ',
  ),
]);
const pick = (obj, fields) => Object.fromEntries(Object.entries(obj).filter(([key]) => fields.has(key)));
async function hash(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
async function asset(env, path) {
  const response = await env.ASSETS.fetch(new Request('http://static/' + path));
  if (!response.ok) fail('asset_missing');
  return response;
}
export async function visitorManifest(env) {
  return (await asset(env, 'static/visitor-manifest.json')).json();
}
export async function renderStaticIndex(env, appearance, sys = {}) {
  const template = await (await asset(env, 'dashboard.html')).text();
  const { site_title, favicon, custom_bg, custom_bg_mobile } = appearance;
  const guestHidden = normalizeGuestHiddenMetrics(sys?.guest_hidden_metrics);
  const { html } = injectAppearanceSettings(template, {
    site_title,
    favicon,
    custom_bg,
    custom_bg_mobile,
    ...(guestHidden.length ? { guest_hidden_metrics: serializeGuestHiddenMetrics(guestHidden) } : {})
  });
  return html
    .replace(/<meta\b[^>]*name=["'](?:apiBase|cfsmx-admin-entry)["'][^>]*>/gi, '')
    .replace(
      /<\/head>/i,
      '<meta name="cfsmx-static-visitor" content="1"><meta name="cfsmx-snapshot-base" content="/snapshot"></head>',
    );
}
const visibleCounts = new WeakMap();
export async function staticSnapshotDue(db, sys, now) {
  if (sys.is_public !== 'true' || sys.static_visitor_enabled !== 'true' || sys.static_visitor_mode !== 'static')
    return false;
  const cfg = { ...STATIC_VISITOR_DEFAULTS, ...sys };
  const slot = Math.floor(now / 60000);
  if (slot % Math.max(1, Math.round(+cfg.static_visitor_push_interval_sec / 60)) === 0) return true;
  if (cfg.static_visitor_history_enabled !== 'true') return false;
  if (!visibleCounts.has(db)) visibleCounts.set(db, (await readStaticStatus(db)).serversCount);
  const count = visibleCounts.get(db);
  return count > 0 && slot % estimateStaticWrites(cfg, count).intervalMin === 0;
}

export async function pushStaticSnapshot(env, settings, options = {}) {
  const sys = { ...STATIC_VISITOR_DEFAULTS, ...settings };
  if (sys.is_public !== 'true') fail('visitor_host_requires_public');
  const now = options.nowMs ?? Date.now();
  const generatedAt = new Date(now).toISOString();
  const slot = Math.floor(now / 60000);
  const manual = !options.scheduled;
  const pushIntervalSec = +sys.static_visitor_push_interval_sec;
  const historyCycleMin = +sys.static_visitor_history_cycle_min;
  const historyEnabled = sys.static_visitor_history_enabled === 'true';
  const home = manual || slot % Math.max(1, Math.round(pushIntervalSec / 60)) === 0;
  if (!home && (!historyEnabled || !(await staticSnapshotDue(env.DB, sys, now)))) return;
  const old = options.binding ?? await readStaticStatus(env.DB);
  const publisher = boundPublisher(env.DB, sys, old, options.publisher || createStaticPublisher(sys));
  const due =
    !options.scheduled ||
    (!old.lastPushAt && !old.lastErrorCode) ||
    !old.savedAt ||
    now - old.savedAt >= 900000;
  try {
    const rows = (
      await env.DB.prepare(
        "SELECT id, history_partition_id, timestamp FROM servers WHERE is_hidden = '0' ORDER BY id ASC",
      ).all()
    ).results;
    visibleCounts.set(env.DB, rows.length);
    const { shardCount, intervalMin } = estimateStaticWrites(sys, rows.length);
    const cursor = options.offset ?? 0;
    if (!Number.isSafeInteger(cursor) || cursor < 0) fail('invalid_cursor');
    const history =
      historyEnabled &&
      options.includeHistory !== false &&
      rows.length &&
      (manual || slot % intervalMin === 0);
    if (!home && !history) return;
    const guestHiddenMetrics = normalizeGuestHiddenMetrics(sys.guest_hidden_metrics);
    const put = (key, value) => publisher.putObject('snapshot/' + key + '.json', JSON.stringify(value));
    let { target, static_visitor_last_config_hash: configHash } = old;
    let changed = false;
    if (home) {
      const appearance = await loadAppearanceOptions(env.DB);
      const data = await buildDashboard(env, { ...sys, ...appearance }, false, false, false, true);
      const refreshSec = +sys.static_visitor_refresh_sec;
      const { site_title, display_mode, preferred_theme, default_language } = appearance;
      const config = {
        ...data.sysConfig,
        ...(guestHiddenMetrics.length ? { guest_hidden_metrics: guestHiddenMetrics } : {}),
        site_title,
        display_mode,
        preferred_theme,
        default_language,
        version: CURRENT_VERSION,
        theme_options: { three_net_panel_count: data.sysConfig.three_net_panel_count },
        is_public: true,
        visitor_only: true,
        authorization: false,
        static_snapshot: true,
        static_refresh_sec: refreshSec,
        static_history_enabled: historyEnabled,
        turnstile_enabled: false,
        turnstile_login_enabled: false,
      };
      configHash = await hash(new TextEncoder().encode(JSON.stringify(config)));
      target = await hash(
        new TextEncoder().encode(
          JSON.stringify([
            sys.cloudflare_account_id,
            sys.static_visitor_r2_bucket,
            sys.static_visitor_r2_jurisdiction,
          ]),
        ),
      );
      changed = old.static_visitor_last_config_hash !== configHash || old.target !== target;
      if (manual || changed) await put('config', { ...config, generatedAt });
      const indices = new Map(rows.map((row, i) => [row.id, Math.floor(i / STATIC_HISTORY_SHARD_SIZE)]));
      const servers = data.servers
        .filter((s) => indices.has(s.id));
      await put('servers', {
        ...data,
        servers: servers.map((s) => ({
          ...pruneServerForGuest(pick(s, publicFields), guestHiddenMetrics),
          historyShard: indices.get(s.id)
        })),
        latestReportUpdates: [],
        generatedAt,
        staticMode: true,
        pushIntervalSec,
        refreshSec,
        historyEnabled,
        historyShardSize: STATIC_HISTORY_SHARD_SIZE,
        historyShardCount: rows.length ? shardCount : 0,
        historyCycleMin,
      });
    }
    const batchSize = Math.max(0, Math.min(9, shardCount - cursor));
    let historyPushedCount = 0;
    // 配置变更与历史撞期时优先刷新配置和首页，定时任务最多写两次。
    if (history && (manual || !changed)) {
      const oldTableExists = !!await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='metrics_history_old'"
      ).first();
      const count = manual ? batchSize : 1;
      const start = manual ? cursor : Math.floor(slot / intervalMin) % shardCount;
      for (let i = 0; i < count; i++) {
        const shard = (start + i) % shardCount;
        const offset = shard * STATIC_HISTORY_SHARD_SIZE;
        const servers = Object.create(null);
        const slice = rows.slice(offset, offset + STATIC_HISTORY_SHARD_SIZE);
        const histories = await getShardHistory(env.DB, slice, HISTORY_ALL_QUERY_COLUMNS.join(', '),
          sys.long_history_points, oldTableExists);
        slice.forEach((server, i) => {
          servers[server.id] = histories[i].map(row => pruneHistoryRowForGuest(omitNullLossProbeFields(row), guestHiddenMetrics));
        });
        await put('history/s' + shard, {
          shard,
          shardCount,
          shardSize: STATIC_HISTORY_SHARD_SIZE,
          hours: 24,
          generatedAt,
          servers,
        });
        historyPushedCount++;
      }
    }
    const archive = manual && historyEnabled && options.includeArchive !== false;
    if (archive) {
      await pushArchive(env.DB, publisher, rows, now, batchSize, cursor, {
        hideProbes: guestHiddenMetrics.includes('probes')
      });
    }
    const state = {
      ...old,
      ...options.sync,
      target,
      static_visitor_last_config_hash: configHash,
      lastPushAt: generatedAt,
      lastHistorySlot: historyPushedCount ? slot : old.lastHistorySlot,
      lastError: '',
      lastErrorCode: '',
      consecutiveErrors: 0,
      serversCount: rows.length,
      historyPushedCount,
    };
    if (due || changed || old.lastErrorCode) await saveStaticStatus(env.DB, state);
    else await publisher.check();
    return { ...state, nextOffset: manual && (history || archive) && cursor + batchSize < shardCount ? cursor + batchSize : null };
  } catch (e) {
    const code = e.code || 'snapshot_failed';
    if (code === 'binding_changed') throw e;
    if (due || old.lastErrorCode !== code) {
      await saveStaticStatus(env.DB, {
        ...old,
        lastError: code,
        lastErrorCode: code,
        consecutiveErrors: (old.consecutiveErrors || 0) + 1,
      });
    } else await publisher.check();
    throw e;
  }
}
export async function runScheduledStaticSnapshotPush(env, sys, nowMs = Date.now()) {
  if (
    sys.is_public === 'true' &&
    sys.static_visitor_enabled === 'true' &&
    sys.static_visitor_mode === 'static'
  )
    return pushStaticSnapshot(env, sys, { scheduled: true, nowMs });
}
export async function syncStaticVisitorAssets(
  env,
  sys,
  { offset = 0, limit = 16, force = false, publisher = createStaticPublisher(sys), buildHash } = {},
) {
  if (sys.is_public !== 'true') fail('visitor_host_requires_public');
  const binding = await readStaticStatus(env.DB);
  const guarded = boundPublisher(env.DB, sys, binding, publisher);
  const manifest = await visitorManifest(env);
  if (buildHash && manifest.buildHash !== buildHash) fail('build_changed');
  const remote = force === true ? null : await publisher.getObject('snapshot/asset-manifest.json');
  const prior = new Map(remote?.files?.map((f) => [f.path, f.sha256]));
  const diff = manifest.files.filter((f) => prior.get(f.path) !== f.sha256);
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > diff.length ||
    !Number.isInteger(limit) ||
    limit < 1
  )
    fail('invalid_cursor');
  // 末批还要写入口、清单、配置和首页，整次请求最多 20 次 PUT。
  const maxAssets = diff.length - offset <= 20 ? 16 : 20;
  const batch = diff.slice(offset, offset + Math.min(limit, maxAssets));
  for (const f of batch) {
    const bytes = await (await asset(env, f.path)).arrayBuffer();
    if ((await hash(bytes)) !== f.sha256) fail('asset_hash_mismatch');
    await guarded.putObject(f.path, bytes, f.contentType);
  }
  const nextOffset = offset + batch.length,
    done = nextOffset === diff.length;
  if (done) {
    const html = await renderStaticIndex(env, await loadAppearanceOptions(env.DB), sys);
    await guarded.putObject('index.html', html, 'text/html; charset=utf-8');
    await guarded.putObject('snapshot/asset-manifest.json', JSON.stringify(manifest));
    await pushStaticSnapshot(env, sys, {
      includeHistory: false, includeArchive: false,
      publisher, binding,
      sync: {
        lastBuildHash: manifest.buildHash,
        lastAssetSyncAt: new Date().toISOString(),
        assetCount: manifest.files.length,
      },
    });
  }
  await guarded.check();
  return { done, nextOffset, total: diff.length, uploaded: batch.length, buildHash: manifest.buildHash };
}
