export const STATIC_VISITOR_DEFAULTS = Object.freeze({
  static_visitor_enabled: 'false',
  static_visitor_mode: 'worker',
  static_visitor_r2_bucket: 'cfsmx-static-visitor',
  static_visitor_r2_jurisdiction: '',
  static_visitor_push_interval_sec: '120',
  static_visitor_history_cycle_min: '15',
  static_visitor_refresh_sec: '120',
  static_visitor_edge_ttl_sec: '60',
  static_visitor_history_enabled: 'true',
  static_visitor_last_config_hash: '',
});
export const STATIC_VISITOR_FIELDS = Object.freeze(Object.keys(STATIC_VISITOR_DEFAULTS));
export function fail(code, message = code) {
  throw Object.assign(new Error(message), { code });
}
export function validateStaticPatch(patch, sys) {
  delete patch.static_visitor_last_config_hash;
  delete patch.static_visitor_handoff_meta;
  const cfg = { ...STATIC_VISITOR_DEFAULTS, ...sys, ...patch };
  const get = (k) => cfg['static_visitor_' + k];
  if (typeof get('r2_bucket') !== 'string') fail('invalid_static_r2_bucket');
  for (const [key, allowed] of Object.entries({
    enabled: ['true', 'false'],
    push_interval_sec: ['60', '120', '300'],
    history_cycle_min: ['10', '15', '30'],
    mode: ['worker', 'static'],
    history_enabled: ['true', 'false'],
    r2_jurisdiction: ['', 'eu', 'us'],
  })) {
    if (!allowed.includes(get(key))) fail('invalid_static_' + key);
  }
  for (const [key, min, max] of [
    ['refresh_sec', 30, 300],
    ['edge_ttl_sec', 10, 300],
  ]) {
    const n = get(key);
    if (!/^\d+$/.test(n) || +n < min || +n > max) fail('invalid_static_' + key);
    if ('static_visitor_' + key in patch) patch['static_visitor_' + key] = String(+n);
  }
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(get('r2_bucket'))) fail('invalid_bucket');
  if (get('enabled') === 'true' && (cfg.is_public !== 'true' || get('mode') !== 'static'))
    fail('static_requires_public_mode');
}
export const r2Disabled = (errors) =>
  /10042|enable R2|subscription|onboarding|not enabled/i.test(JSON.stringify(errors));
export const r2Message =
  '当前账号尚未在 Cloudflare 控制台开通 R2，需绑定支付方式激活，10GB/100万写/1000万读免费层内 0 费用';

export const STATIC_HISTORY_SHARD_SIZE = 10;
export const STATIC_BASELINE_SERVER_COUNT = 50;

export function estimateStaticWrites(settings, serverCount = STATIC_BASELINE_SERVER_COUNT) {
  const cfg = { ...STATIC_VISITOR_DEFAULTS, ...settings };
  const pushIntervalSec = Number(cfg.static_visitor_push_interval_sec);
  const historyCycleMin = Number(cfg.static_visitor_history_cycle_min);
  const historyEnabled = cfg.static_visitor_history_enabled === 'true';
  const serversWrites = Math.round(43200 / (pushIntervalSec / 60));
  const shardCount = Math.max(1, Math.ceil(serverCount / STATIC_HISTORY_SHARD_SIZE));
  const intervalMin = Math.max(1, Math.floor(historyCycleMin / shardCount));
  const historyWrites = historyEnabled && serverCount > 0 ? Math.round(43200 / intervalMin) : 0;
  const total = serversWrites + historyWrites;
  return {
    serverCount,
    shardCount,
    intervalMin,
    serversWrites,
    historyWrites,
    total,
    pct: Number((total / 10000).toFixed(1)),
  };
}
