import { normalizeVisitorOnlyHosts } from '../shared/visitorHost.js';
import { STATIC_VISITOR_DEFAULTS } from '../shared/staticVisitor.js';
import { ServiceError } from '../utils/serviceError.js';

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
    bindingVersion: 0,
    publishedHosts: [],
    assetCount: 0,
    serversCount: 0,
    historyPushedCount: 0,
    ...(row ? JSON.parse(row.value) : {}),
  };
}

const protectedFields = ['static_visitor_mode', 'visitor_host_mode', 'visitor_only_hosts',
  'static_visitor_r2_bucket', 'static_visitor_r2_jurisdiction'];

export async function guardStaticBinding(db, patch, sys) {
  if (!protectedFields.some(k => patch[k] !== undefined)) return;
  const binding = await readStaticStatus(db);
  if (!binding.publishedHosts.length) return;
  const cfg = { ...STATIC_VISITOR_DEFAULTS, ...sys };
  const hosts = normalizeVisitorOnlyHosts(patch.visitor_only_hosts);
  if ((patch.static_visitor_mode !== undefined && patch.static_visitor_mode !== 'static') ||
      (patch.visitor_host_mode !== undefined && patch.visitor_host_mode !== 'dedicated') ||
      (patch.static_visitor_r2_bucket !== undefined && patch.static_visitor_r2_bucket !== (binding.bucket ?? cfg.static_visitor_r2_bucket)) ||
      (patch.static_visitor_r2_jurisdiction !== undefined && patch.static_visitor_r2_jurisdiction !== (binding.jurisdiction ?? cfg.static_visitor_r2_jurisdiction)) ||
      (patch.visitor_only_hosts !== undefined && (!hosts.ok || binding.publishedHosts.some(h => !hosts.hosts.includes(h))))) {
    throw new ServiceError('rollback_required', '请先回退已发布的 R2 绑定', 409);
  }
}

// 与站点 CAS 同批执行。前一条写入未命中时，绑定关系也保持不变。
export function bindingStatement(db, binding) {
  return db.prepare(`INSERT INTO settings (key,value)
    SELECT 'static_visitor_status', ? WHERE changes() = 1
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
    .bind(JSON.stringify({ ...binding, bindingVersion: binding.bindingVersion + 1, savedAt: Date.now() }));
}

export async function saveStaticStatus(db, state) {
  const result = await db.prepare(`UPDATE settings SET value = ?
    WHERE key = 'static_visitor_status' AND json_array_length(value,'$.publishedHosts') > 0
    AND coalesce(json_extract(value,'$.bindingVersion'),0) = ?`)
    .bind(JSON.stringify({ ...state, savedAt: Date.now() }), state.bindingVersion).run();
  if (!result.meta.changes) throw new ServiceError('binding_changed', '绑定已变更，请刷新状态', 409);
}

export function boundPublisher(db, sys, binding, publisher) {
  const cfg = { ...STATIC_VISITOR_DEFAULTS, ...sys };
  if (!binding.publishedHosts.length) throw new ServiceError('static_not_provisioned', '请先开通静态站', 409);
  if ((binding.bucket && binding.bucket !== cfg.static_visitor_r2_bucket) ||
      (binding.jurisdiction !== undefined && binding.jurisdiction !== cfg.static_visitor_r2_jurisdiction))
    throw new ServiceError('binding_changed', '绑定目标已变更', 409);
  return {
    async check() {
      const current = await readStaticStatus(db);
      if (current.bindingVersion !== binding.bindingVersion || !current.publishedHosts.length)
        throw new ServiceError('binding_changed', '绑定已变更，请刷新状态', 409);
    },
    async putObject(...args) {
      await this.check();
      return publisher.putObject(...args);
    }
  };
}
