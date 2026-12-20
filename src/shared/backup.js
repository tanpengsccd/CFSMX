// 前后端共用的便携备份格式解析与构造工具。
// 导出默认使用 format: 'cfsmx-backup'；解析函数兼容：
// - 新版：{ format: 'cfsmx-backup', version, exported_at, servers, settings }
// - 旧版：{ format: 'cfsm-backup', version, exported_at, servers, settings }
// - 历史无 format 字段对象：{ servers, settings }
// - 早期纯服务器数组：[{ id, name, ... }]
// 解析结果统一成 { servers, settings }，settings 缺失时返回 null，只导入服务器。

export const BACKUP_FORMAT = 'cfsmx-backup';
export const LEGACY_BACKUP_FORMATS = Object.freeze(['cfsm-backup']);
export const SUPPORTED_BACKUP_FORMATS = Object.freeze([BACKUP_FORMAT, ...LEGACY_BACKUP_FORMATS]);
export const BACKUP_SCHEMA_VERSION = 1;

export function createServerBackupPayload({
  servers = [],
  settings = null,
  asset_meta = undefined,
  exported_at = new Date().toISOString(),
  version = BACKUP_SCHEMA_VERSION,
  format = BACKUP_FORMAT
} = {}) {
  const payload = {
    format,
    version,
    exported_at,
    servers: Array.isArray(servers) ? servers : []
  };
  if (asset_meta && typeof asset_meta === 'object' && !Array.isArray(asset_meta)) {
    payload.asset_meta = asset_meta;
  }
  if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
    payload.settings = settings;
  }
  return payload;
}

export function formatServerBackup(options = {}, space = 2) {
  return JSON.stringify(createServerBackupPayload(options), null, space);
}

export function buildServerBackupFilename(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const stamp = Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
  return `cfsmx-backup-${stamp}.json`;
}

export function parseServerBackup(text) {
  const parsed = JSON.parse(text);

  if (Array.isArray(parsed)) {
    return { servers: parsed, settings: null };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { servers: [], settings: null };
  }

  // 显式 format 存在时仅接受已知格式（cfsmx-backup / cfsm-backup），缺省 format 视为历史对象兼容导入
  if (parsed.format !== undefined && parsed.format !== null && parsed.format !== '') {
    const fmt = String(parsed.format).trim();
    if (!SUPPORTED_BACKUP_FORMATS.includes(fmt)) {
      return { servers: [], settings: null };
    }
  }

  const settings = parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)
    ? parsed.settings
    : null;

  return {
    servers: Array.isArray(parsed.servers) ? parsed.servers : [],
    settings
  };
}
