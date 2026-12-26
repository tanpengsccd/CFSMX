import { readBoundedJson } from '../utils/requestBody.js';
import { constantTimeSecretMatch } from '../services/harnessStorage.js';
import { getServerDetail, clearMetricsHistoryCacheForServer } from '../utils/cache.js';
import { ensureServerOptimization, buildHistoryId } from '../database/indexOptimization.js';
import { initDatabase } from '../database/schema.js';
import { addHistoryColumns } from '../database/updateDatabase.js';
import { upsertBackfillDailyRollups } from '../services/latencyArchive.js';
import { loadSiteSettings, sanitizeUserAgent } from '../utils/settings.js';
import { normalizeAgentVersion } from '../utils/metricsIngestion.js';
import { HISTORY_INSERT_COLUMNS } from '../utils/historyFields.js';
import { AGENT_UA_HEADER } from '../utils/agentConfig.js';
import { dayMs, utcDay } from '../shared/latencyArchiveRollup.js';
import {
  createBadRequestResponse,
  createErrorResponse,
  createUnauthorizedResponse
} from '../utils/errors.js';

export const BACKFILL_SCHEMA_VERSION = 1;
export const BACKFILL_MAX_REQUEST_BYTES = 64 * 1024;
export const BACKFILL_MAX_POINTS_PER_BATCH = 48;
export const BACKFILL_D1_BATCH_CHUNK_SIZE = 24;
export const BACKFILL_DEFAULT_RETRY_AFTER_SEC = 20;

// 轻量单 Isolate 限速窗口（仅存不可变数值，零额外 D1 读取、零跨请求共享 I/O Promise）
const BACKFILL_MIN_INTERVAL_MS = 10_000;
const BACKFILL_WINDOW_MS = 60_000;
const BACKFILL_MAX_BATCHES_PER_WINDOW = 6;
const BACKFILL_RATE_LIMIT_MAX_ENTRIES = 512;

const HISTORY_MAX_AGE_MS = 8 * dayMs;
const DAILY_ROLLUP_MAX_AGE_MS = 366 * dayMs;
const FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
const UTC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const PROBE_KEYS_HISTORY = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'];
const PROBE_KEYS_DAILY = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'];

const backfillRateState = new Map();

export function resetBackfillRateLimitForTest() {
  backfillRateState.clear();
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...extraHeaders
    }
  });
}

function createUnprocessableResponse(text, error = text) {
  return jsonResponse({ ok: false, error, code: 422, text }, 422);
}

function createPayloadTooLargeResponse(text = 'payload_too_large') {
  return jsonResponse(
    { ok: false, error: 'Payload too large', code: 413, text },
    413,
    { 'Retry-After': '120' }
  );
}

function createRateLimitedResponse(retryAfterSec) {
  const sec = Math.max(10, Math.min(300, Math.ceil(retryAfterSec)));
  return jsonResponse(
    {
      ok: false,
      error: 'Backfill rate limit exceeded',
      code: 429,
      text: 'rate_limited',
      retry_after_sec: sec
    },
    429,
    { 'Retry-After': String(sec) }
  );
}

function checkRateLimit(serverId, nowMs) {
  const prev = backfillRateState.get(serverId);
  if (!prev) return { allowed: true };
  const sinceLast = nowMs - prev.lastAcceptedAt;
  if (sinceLast < BACKFILL_MIN_INTERVAL_MS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(BACKFILL_DEFAULT_RETRY_AFTER_SEC, Math.ceil((BACKFILL_MIN_INTERVAL_MS - sinceLast) / 1000))
    };
  }
  const inSameWindow = nowMs - prev.windowStart < BACKFILL_WINDOW_MS;
  const count = inSameWindow ? prev.countInWindow : 0;
  if (count >= BACKFILL_MAX_BATCHES_PER_WINDOW) {
    const remaining = Math.ceil((BACKFILL_WINDOW_MS - (nowMs - prev.windowStart)) / 1000);
    return {
      allowed: false,
      retryAfterSec: Math.max(BACKFILL_DEFAULT_RETRY_AFTER_SEC, remaining)
    };
  }
  return { allowed: true };
}

function consumeRateLimit(serverId, nowMs) {
  if (backfillRateState.size >= BACKFILL_RATE_LIMIT_MAX_ENTRIES) {
    for (const [key, entry] of backfillRateState) {
      if (nowMs - entry.lastAcceptedAt > BACKFILL_WINDOW_MS) {
        backfillRateState.delete(key);
      }
    }
    if (backfillRateState.size >= BACKFILL_RATE_LIMIT_MAX_ENTRIES) {
      const oldestKey = backfillRateState.keys().next().value;
      if (oldestKey !== undefined) backfillRateState.delete(oldestKey);
    }
  }
  const prev = backfillRateState.get(serverId);
  const inSameWindow = prev && (nowMs - prev.windowStart < BACKFILL_WINDOW_MS);
  backfillRateState.set(serverId, {
    lastAcceptedAt: nowMs,
    windowStart: inSameWindow ? prev.windowStart : nowMs,
    countInWindow: (inSameWindow ? prev.countInWindow : 0) + 1
  });
}

function toFiniteNonNegNumber(value, fallback = 0) {
  if (value === null || value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function toFiniteNonNegInt(value, fallback = 0) {
  return Math.round(toFiniteNonNegNumber(value, fallback));
}

function toOptionalDiskMetric(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function toOptionalProbePing(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function toOptionalProbeLoss(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return n;
}

function validateHistoryPoints(points, partitionId, nowMs) {
  const minTs = nowMs - HISTORY_MAX_AGE_MS;
  const maxTs = nowMs + FUTURE_CLOCK_SKEW_MS;
  const seenIds = new Set();
  const rows = [];
  let inBatchDuplicates = 0;
  let highestBucketTs = null;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!pt || typeof pt !== 'object' || Array.isArray(pt)) {
      return { ok: false, text: 'invalid_point', error: `points[${i}] must be an object` };
    }
    const bucketTs = Number(pt.bucket_ts);
    if (!Number.isSafeInteger(bucketTs) || bucketTs <= 0) {
      return { ok: false, text: 'invalid_bucket_ts', error: `points[${i}].bucket_ts must be a positive integer ms` };
    }
    if (bucketTs < minTs || bucketTs > maxTs) {
      return {
        ok: false,
        text: 'bucket_ts_out_of_range',
        error: `points[${i}].bucket_ts is outside the 7-day history backfill window`
      };
    }

    let historyId;
    try {
      historyId = buildHistoryId(partitionId, bucketTs);
    } catch {
      return { ok: false, text: 'invalid_bucket_ts', error: `points[${i}].bucket_ts cannot be indexed` };
    }

    if (highestBucketTs === null || bucketTs > highestBucketTs) {
      highestBucketTs = bucketTs;
    }

    if (seenIds.has(historyId)) {
      inBatchDuplicates += 1;
      continue;
    }
    seenIds.add(historyId);

    const diskMax = pt.disk_max && typeof pt.disk_max === 'object' ? pt.disk_max : {};
    rows.push({
      historyId,
      bucketTs,
      cpu: toFiniteNonNegNumber(pt.cpu_avg, 0),
      netInSpeed: toFiniteNonNegNumber(pt.net_in_speed_max, 0),
      netOutSpeed: toFiniteNonNegNumber(pt.net_out_speed_max, 0),
      netRx: toFiniteNonNegNumber(pt.net_rx, 0),
      netTx: toFiniteNonNegNumber(pt.net_tx, 0),
      netRxMonthly: toFiniteNonNegNumber(pt.net_rx_monthly, 0),
      netTxMonthly: toFiniteNonNegNumber(pt.net_tx_monthly, 0),
      processes: toFiniteNonNegInt(pt.processes_max, 0),
      tcpConn: toFiniteNonNegInt(pt.tcp_conn_max, 0),
      udpConn: toFiniteNonNegInt(pt.udp_conn_max, 0),
      ramTotal: toFiniteNonNegNumber(pt.ram_total, 0),
      ramUsed: toFiniteNonNegNumber(pt.ram_used_avg, 0),
      swapTotal: toFiniteNonNegNumber(pt.swap_total, 0),
      swapUsed: toFiniteNonNegNumber(pt.swap_used_avg, 0),
      diskTotal: toFiniteNonNegNumber(pt.disk_total, 0),
      diskUsed: toFiniteNonNegNumber(pt.disk_used, 0),
      diskReadBps: toOptionalDiskMetric(diskMax.read_bps),
      diskWriteBps: toOptionalDiskMetric(diskMax.write_bps),
      diskReadIops: toOptionalDiskMetric(diskMax.read_iops),
      diskWriteIops: toOptionalDiskMetric(diskMax.write_iops),
      diskAwaitMs: toOptionalDiskMetric(diskMax.await_ms),
      diskUtil: toOptionalDiskMetric(diskMax.util),
      pings: PROBE_KEYS_HISTORY.map((k) => toOptionalProbePing(pt[`ping_${k}_avg`])),
      losses: PROBE_KEYS_HISTORY.map((k) => toOptionalProbeLoss(pt[`loss_${k}_avg`]))
    });
  }

  return { ok: true, rows, inBatchDuplicates, highestBucketTs };
}

function validateDailyRollupPoints(points, nowMs) {
  const minTs = nowMs - DAILY_ROLLUP_MAX_AGE_MS;
  const maxTs = nowMs + FUTURE_CLOCK_SKEW_MS;
  const todayUtc = utcDay(nowMs);
  const seenDays = new Set();
  const entries = [];
  let inBatchDuplicates = 0;
  let highestBucketTs = null;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!pt || typeof pt !== 'object' || Array.isArray(pt)) {
      return { ok: false, text: 'invalid_point', error: `points[${i}] must be an object` };
    }
    const bucketTs = Number(pt.bucket_ts);
    if (!Number.isSafeInteger(bucketTs) || bucketTs <= 0) {
      return { ok: false, text: 'invalid_bucket_ts', error: `points[${i}].bucket_ts must be a positive integer ms` };
    }
    if (bucketTs < minTs || bucketTs > maxTs) {
      return {
        ok: false,
        text: 'bucket_ts_out_of_range',
        error: `points[${i}].bucket_ts is outside the 365-day daily rollup window`
      };
    }

    const expectedDay = utcDay(bucketTs);
    const utcDate = typeof pt.utc_date === 'string' ? pt.utc_date.trim() : '';
    if (!UTC_DATE_RE.test(utcDate) || utcDate !== expectedDay || utcDate > todayUtc) {
      return {
        ok: false,
        text: 'invalid_utc_date',
        error: `points[${i}].utc_date must be a valid non-future YYYY-MM-DD matching bucket_ts`
      };
    }

    if (highestBucketTs === null || bucketTs > highestBucketTs) {
      highestBucketTs = bucketTs;
    }

    if (seenDays.has(utcDate)) {
      inBatchDuplicates += 1;
      continue;
    }
    seenDays.add(utcDate);

    // 严格遵守 latency_daily_rollup 的 summary_json 契约：仅存 probe -> [avgMs, maxMs, lossTenths]
    const latencySummary = {};
    for (const k of PROBE_KEYS_DAILY) {
      const ping = toOptionalProbePing(pt[`ping_${k}_avg`]);
      const loss = toOptionalProbeLoss(pt[`loss_${k}_avg`]);
      if (ping === null && loss === null) continue;
      const avgMs = ping !== null && ping >= 0 ? Math.max(1, Math.round(ping)) : -1;
      const lossTenths = loss !== null ? Math.round(Math.min(100, loss) * 10) : 0;
      latencySummary[k] = [avgMs, avgMs, lossTenths];
    }

    const resourceSummary = {
      cpu_avg: toFiniteNonNegNumber(pt.cpu_avg, 0),
      cpu_max: toFiniteNonNegNumber(pt.cpu_max, 0),
      ram_used_avg: toFiniteNonNegInt(pt.ram_used_avg, 0),
      ram_used_max: toFiniteNonNegInt(pt.ram_used_max, 0),
      ram_total: toFiniteNonNegInt(pt.ram_total, 0),
      disk_used: toFiniteNonNegInt(pt.disk_used, 0),
      disk_total: toFiniteNonNegInt(pt.disk_total, 0),
      net_in_speed_max: toFiniteNonNegInt(pt.net_in_speed_max, 0),
      net_out_speed_max: toFiniteNonNegInt(pt.net_out_speed_max, 0),
      net_rx_delta: toFiniteNonNegInt(pt.net_rx_delta, 0),
      net_tx_delta: toFiniteNonNegInt(pt.net_tx_delta, 0)
    };

    entries.push({
      day: utcDate,
      bucketTs,
      samples: Math.max(1, toFiniteNonNegInt(pt.sample_count, 1)),
      latencySummaryJson: JSON.stringify(latencySummary),
      resourceSummaryJson: JSON.stringify(resourceSummary)
    });
  }

  return { ok: true, entries, inBatchDuplicates, highestBucketTs };
}

async function persistHistoryBackfillRows(db, serverId, rows, agentVersion, regionCode) {
  const sql = `
    INSERT OR IGNORE INTO metrics_history (
      ${HISTORY_INSERT_COLUMNS.join(', ')}
    ) VALUES (
      ${HISTORY_INSERT_COLUMNS.map(() => '?').join(', ')}
    )
  `;

  const bindRow = (r) => db.prepare(sql).bind(
    r.historyId,
    serverId,
    r.bucketTs,
    agentVersion || '',
    r.cpu,
    '0 0 0',
    r.netInSpeed,
    r.netOutSpeed,
    r.netRx,
    r.netTx,
    r.processes,
    r.tcpConn,
    r.udpConn,
    r.pings[0],
    r.pings[1],
    r.pings[2],
    r.pings[3],
    r.pings[4],
    r.pings[5],
    r.pings[6],
    r.pings[7],
    r.losses[0],
    r.losses[1],
    r.losses[2],
    r.losses[3],
    r.losses[4],
    r.losses[5],
    r.losses[6],
    r.losses[7],
    r.ramTotal,
    r.ramUsed,
    r.swapTotal,
    r.swapUsed,
    r.diskTotal,
    r.diskUsed,
    r.diskReadBps,
    r.diskWriteBps,
    r.diskReadIops,
    r.diskWriteIops,
    r.diskAwaitMs,
    r.diskUtil,
    0,
    '',
    '',
    '',
    '',
    '',
    regionCode || '',
    '0',
    '0',
    '',
    r.netRxMonthly,
    r.netTxMonthly
  );

  const runChunk = async (chunk) => {
    try {
      return await db.batch(chunk.map(bindRow));
    } catch (error) {
      const msg = String(error?.message || '');
      if (/no such table:\s*metrics_history/i.test(msg)) {
        await initDatabase(db);
        return await db.batch(chunk.map(bindRow));
      }
      if (/has no column/i.test(msg)) {
        await addHistoryColumns(db);
        return await db.batch(chunk.map(bindRow));
      }
      throw error;
    }
  };

  let accepted = 0;
  let deduplicated = 0;

  for (let offset = 0; offset < rows.length; offset += BACKFILL_D1_BATCH_CHUNK_SIZE) {
    const chunk = rows.slice(offset, offset + BACKFILL_D1_BATCH_CHUNK_SIZE);
    const results = await runChunk(chunk);
    for (const res of results) {
      const changes = Number(res?.meta?.changes ?? 0);
      if (changes > 0) accepted += 1;
      else deduplicated += 1;
    }
  }

  return { accepted, deduplicated };
}

/**
 * Tiered rate-limited offline backfill endpoint (`POST /api/agent/backfill` and `<agent_report_path>/backfill`).
 * Strictly preserves real-time state, suppresses all alert notifications (`skip_alerts`), and guarantees
 * deterministic idempotency by `(server_id, tier, bucket_ts)`.
 */
export async function handleAgentBackfill(request, env, _ctx) {
  try {
    // 1. 鉴权：X-CFSM-Secret 常量时间校验（与 WSS 握手及 cfsmx-agent 契约一致）
    const secret = request.headers.get('X-CFSM-Secret');
    if (typeof secret !== 'string' || !secret || !await constantTimeSecretMatch(secret, env.API_SECRET)) {
      return createUnauthorizedResponse('Invalid secret');
    }

    // 2. User-Agent 校验（与配置 settings.ua 默认 'cfsm' 一致，失败不泄露 X-Ua）
    const settings = await loadSiteSettings(env.DB);
    const expectedUa = sanitizeUserAgent(settings?.ua);
    const requestUa = (request.headers.get('User-Agent') || '').trim();
    if (!requestUa || requestUa !== expectedUa) {
      return jsonResponse({ ok: false, error: 'Invalid User-Agent', code: 403, text: 'invalid_user_agent' }, 403);
    }

    // 3. 有界 JSON 读取（防超大载荷击穿 Worker 内存/CPU）
    const data = await readBoundedJson(request, BACKFILL_MAX_REQUEST_BYTES);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return createBadRequestResponse('Invalid payload');
    }

    // 4. 契约顶层字段校验
    if (data.schema_version !== BACKFILL_SCHEMA_VERSION) {
      return createUnprocessableResponse('unsupported_schema_version', 'Unsupported backfill schema_version');
    }

    const serverId = typeof data.server_id === 'string' ? data.server_id.trim() : '';
    if (!serverId || serverId.length > 128) {
      return createUnprocessableResponse('invalid_server_id', 'Invalid server_id');
    }

    const tier = data.tier;
    if (tier !== 'history' && tier !== 'daily_rollup') {
      return createUnprocessableResponse('invalid_tier', 'tier must be "history" or "daily_rollup"');
    }

    const bucketSeconds = Number(data.bucket_seconds);
    if (tier === 'history') {
      if (!Number.isInteger(bucketSeconds) || bucketSeconds < 60 || bucketSeconds > 3600) {
        return createUnprocessableResponse('invalid_bucket_seconds', 'history bucket_seconds must be 60..3600');
      }
    } else if (!Number.isInteger(bucketSeconds) || bucketSeconds !== 86400) {
      return createUnprocessableResponse('invalid_bucket_seconds', 'daily_rollup bucket_seconds must be 86400');
    }

    if (!Array.isArray(data.points) || data.points.length === 0) {
      return createUnprocessableResponse('empty_points', 'points must be a non-empty array');
    }
    if (data.points.length > BACKFILL_MAX_POINTS_PER_BATCH) {
      return createPayloadTooLargeResponse('too_many_points');
    }

    // 5. 校验节点存在性（严禁自动创建节点，防刷库）
    let serverDetail = await getServerDetail(env.DB, serverId, true);
    if (!serverDetail) {
      return jsonResponse(
        { ok: false, error: 'Server not found', code: 404, text: 'server_not_found' },
        404,
        { 'Retry-After': '300' }
      );
    }

    // 6. 单节点限速检查（零 D1 读开销；超频返回 429 + Retry-After）
    const nowMs = Date.now();
    const rate = checkRateLimit(serverId, nowMs);
    if (!rate.allowed) {
      return createRateLimitedResponse(rate.retryAfterSec);
    }

    const agentVersion = normalizeAgentVersion(request.headers.get('X-Agent-Version'));
    const regionCode = request.cf?.country || request.headers?.get('cf-ipcountry') || '';

    // 7. 分级幂等落库（绝不覆写 servers 实时状态、绝不广播 WS、绝不触发告警）
    if (tier === 'history') {
      let partitionId = Number(serverDetail.history_partition_id);
      if (!Number.isInteger(partitionId) || partitionId <= 0) {
        await ensureServerOptimization(env.DB, serverId);
        serverDetail = await getServerDetail(env.DB, serverId, true);
        partitionId = Number(serverDetail?.history_partition_id);
        if (!Number.isInteger(partitionId) || partitionId <= 0) {
          return createBadRequestResponse('Missing history_partition_id');
        }
      }

      const validated = validateHistoryPoints(data.points, partitionId, nowMs);
      if (!validated.ok) {
        return createUnprocessableResponse(validated.text, validated.error);
      }

      consumeRateLimit(serverId, nowMs);
      const { accepted, deduplicated } = await persistHistoryBackfillRows(
        env.DB,
        serverId,
        validated.rows,
        agentVersion,
        regionCode
      );
      if (accepted > 0) {
        clearMetricsHistoryCacheForServer(serverId);
      }

      return jsonResponse(
        {
          ok: true,
          accepted,
          deduplicated: deduplicated + validated.inBatchDuplicates,
          highest_bucket_ts: validated.highestBucketTs,
          retry_after_sec: BACKFILL_DEFAULT_RETRY_AFTER_SEC
        },
        200,
        expectedUa ? { [AGENT_UA_HEADER]: expectedUa } : {}
      );
    }

    // tier === 'daily_rollup'
    const validated = validateDailyRollupPoints(data.points, nowMs);
    if (!validated.ok) {
      return createUnprocessableResponse(validated.text, validated.error);
    }

    consumeRateLimit(serverId, nowMs);
    const { accepted, deduplicated } = await upsertBackfillDailyRollups(
      env.DB,
      serverId,
      validated.entries
    );

    return jsonResponse(
      {
        ok: true,
        accepted,
        deduplicated: deduplicated + validated.inBatchDuplicates,
        highest_bucket_ts: validated.highestBucketTs,
        retry_after_sec: BACKFILL_DEFAULT_RETRY_AFTER_SEC
      },
      200,
      expectedUa ? { [AGENT_UA_HEADER]: expectedUa } : {}
    );
  } catch (e) {
    if (e?.code === 413) return createPayloadTooLargeResponse();
    if (e?.code === 400) return createBadRequestResponse(e.message || 'Invalid JSON');
    return createErrorResponse(e, true);
  }
}
