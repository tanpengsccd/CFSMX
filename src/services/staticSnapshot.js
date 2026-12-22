import { buildDashboard, omitNullLossProbeFields } from '../handlers/dashboard.js';
import { injectAppearanceSettings } from '../handlers/frontend.js';
import { getMetricsHistory } from '../database/schema.js';
import {
  HISTORY_ALL_QUERY_COLUMNS,
  NUMERIC_METRIC_FIELDS,
  PROBE_METRIC_FIELDS,
} from '../utils/historyFields.js';
import { CURRENT_VERSION } from '../utils/config.js';
import { loadAppearanceOptions } from '../utils/settings.js';
import { fail, STATIC_VISITOR_DEFAULTS } from '../shared/staticVisitor.js';
import { createStaticPublisher } from './staticPublisher.js';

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
export async function renderStaticIndex(env, appearance) {
  const template = await (await asset(env, 'dashboard.html')).text();
  const { site_title, favicon, custom_bg, custom_bg_mobile } = appearance;
  const { html } = injectAppearanceSettings(template, { site_title, favicon, custom_bg, custom_bg_mobile });
  return html
    .replace(/<meta\b[^>]*name=["'](?:apiBase|cfsmx-admin-entry)["'][^>]*>/gi, '')
    .replace(
      /<\/head>/i,
      '<meta name="cfsmx-static-visitor" content="1"><meta name="cfsmx-snapshot-base" content="/snapshot"></head>',
    );
}
export async function readStaticStatus(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'static_visitor_status'").first();
  return {
    lastPushAt: null,
    lastAssetSyncAt: null,
    lastBuildHash: '',
    lastHistorySlot: null,
    lastError: '',
    lastErrorCode: '',
    consecutiveErrors: 0,
    publishedHosts: [],
    assetCount: 0,
    serversCount: 0,
    historyPushedCount: 0,
    ...(row ? JSON.parse(row.value) : {}),
  };
}
export async function saveStaticStatus(db, state) {
  await db
    .prepare(
      "INSERT INTO settings (key,value) VALUES ('static_visitor_status',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )
    .bind(JSON.stringify({ ...state, savedAt: Date.now() }))
    .run();
}
export function historyBatch(servers, slot, size) {
  const rows = [...servers].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return rows.slice(0, size).map((_, i) => rows[(slot * size + i) % rows.length]);
}
const recentConfig = new WeakMap();
export async function pushStaticSnapshot(env, settings, options = {}) {
  const sys = { ...STATIC_VISITOR_DEFAULTS, ...settings };
  if (sys.is_public !== 'true') fail('visitor_host_requires_public');
  const old = await readStaticStatus(env.DB);
  const now = Date.now(),
    generatedAt = new Date(now).toISOString(),
    slot = Math.floor(now / 60000);
  const due = !options.scheduled || (!old.lastPushAt && !old.lastErrorCode) || !old.savedAt || now - old.savedAt >= 900000;
  try {
    const publisher = options.publisher || createStaticPublisher(sys);
    const appearance = await loadAppearanceOptions(env.DB);
    const data = await buildDashboard(env, { ...sys, ...appearance }, false, false, false, true);
    const refreshSec = +sys.static_visitor_refresh_sec,
      historyEnabled = sys.static_visitor_history_enabled === 'true';
    const { site_title, display_mode, preferred_theme, default_language } = appearance;
    const config = {
      ...data.sysConfig,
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
    const configHash = await hash(new TextEncoder().encode(JSON.stringify(config)));
    const target = await hash(
      new TextEncoder().encode(
        JSON.stringify([
          sys.static_visitor_provider,
          sys.cloudflare_account_id,
          sys.static_visitor_r2_bucket,
          sys.static_visitor_r2_jurisdiction,
          sys.static_visitor_put_base_url,
        ]),
      ),
    );
    const cached = recentConfig.get(env.DB);
    const prior = cached && cached.savedAt === old.savedAt ? cached : old;
    const changed = prior.static_visitor_last_config_hash !== configHash || prior.target !== target;
    const put = (key, value) => publisher.putObject('snapshot/' + key + '.json', JSON.stringify(value));
    if (!options.scheduled || changed) await put('config', { ...config, generatedAt });
    const servers = data.servers.filter((s) => !Number(s.is_hidden));
    await put('servers', {
      ...data,
      servers: servers.map((s) => pick(s, publicFields)),
      latestReportUpdates: [],
      generatedAt,
      staticMode: true,
      refreshSec,
      historyEnabled,
    });
    let historyPushedCount = 0;
    if (historyEnabled && options.includeHistory !== false) {
      const size = Math.max(
        1,
        Math.min(8, Math.floor(Number(options.historyBatchSize) || +sys.static_visitor_history_batch_size)),
      );
      for (const server of historyBatch(servers, slot, size)) {
        const points = await getMetricsHistory(
          env.DB,
          server.id,
          24,
          HISTORY_ALL_QUERY_COLUMNS.join(', '),
          server,
          data.sysConfig.long_history_points,
        );
        await put('history/' + server.id, {
          id: server.id,
          hours: 24,
          generatedAt,
          points: points.map(omitNullLossProbeFields),
        });
        historyPushedCount++;
      }
    }
    const state = {
      ...old,
      ...options.sync,
      target,
      static_visitor_last_config_hash: configHash,
      lastPushAt: generatedAt,
      lastHistorySlot: slot,
      lastError: '',
      lastErrorCode: '',
      consecutiveErrors: 0,
      serversCount: servers.length,
      historyPushedCount,
    };
    if (due || old.lastErrorCode) await saveStaticStatus(env.DB, state);
    else recentConfig.set(env.DB, state);
    return state;
  } catch (e) {
    const code = e.code || 'snapshot_failed';
    if (due || old.lastErrorCode !== code)
      await saveStaticStatus(env.DB, {
        ...old,
        lastError: code,
        lastErrorCode: code,
        consecutiveErrors: (old.consecutiveErrors || 0) + 1,
      });
    throw e;
  }
}
export async function runScheduledStaticSnapshotPush(env, sys) {
  if (
    sys.is_public === 'true' &&
    sys.static_visitor_enabled === 'true' &&
    sys.static_visitor_mode === 'static'
  )
    return pushStaticSnapshot(env, sys, { scheduled: true });
}
export async function syncStaticVisitorAssets(
  env,
  sys,
  { offset = 0, limit = 16, force = false, publisher = createStaticPublisher(sys), buildHash } = {},
) {
  if (sys.is_public !== 'true') fail('visitor_host_requires_public');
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
  const batch = diff.slice(offset, offset + Math.min(limit, 20));
  for (const f of batch) {
    const bytes = await (await asset(env, f.path)).arrayBuffer();
    if ((await hash(bytes)) !== f.sha256) fail('asset_hash_mismatch');
    await publisher.putObject(f.path, bytes, f.contentType);
  }
  const nextOffset = offset + batch.length,
    done = nextOffset === diff.length;
  if (done) {
    const html = await renderStaticIndex(env, await loadAppearanceOptions(env.DB));
    await publisher.putObject('index.html', html, 'text/html; charset=utf-8');
    await publisher.putObject('snapshot/asset-manifest.json', JSON.stringify(manifest));
    await pushStaticSnapshot(env, sys, {
      includeHistory: false,
      publisher,
      sync: {
        lastBuildHash: manifest.buildHash,
        lastAssetSyncAt: new Date().toISOString(),
        assetCount: manifest.files.length,
      },
    });
  }
  return { done, nextOffset, total: diff.length, uploaded: batch.length, buildHash: manifest.buildHash };
}
