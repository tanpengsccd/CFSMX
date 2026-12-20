// 已并入 CFSMX 内置版的旧外置 Emerald Light 主题精准识别工具。
// 仅命中 tanpengsccd/cf-server-monitor-theme-emerald-light（大小写不敏感，
// 兼容 github.com/<owner>/<repo>/tree/... 与 raw.githubusercontent.com/<owner>/<repo>/...），
// 绝不误伤任何其他第三方 GitHub 外置主题。

export const LEGACY_BUILTIN_EMERALD_OWNER = 'tanpengsccd';
export const LEGACY_BUILTIN_EMERALD_REPO = 'cf-server-monitor-theme-emerald-light';

export function isLegacyBuiltinEmeraldThemeUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return false;

  let url;
  try {
    url = new URL(raw);
  } catch (_) {
    return false;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;

  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 3) return false;

  const owner = parts[0].toLowerCase();
  const repo = parts[1].toLowerCase();
  if (owner !== LEGACY_BUILTIN_EMERALD_OWNER || repo !== LEGACY_BUILTIN_EMERALD_REPO) {
    return false;
  }

  if (host === 'github.com') {
    return parts.length >= 4 && parts[2].toLowerCase() === 'tree' && Boolean(parts[3]);
  }
  if (host === 'raw.githubusercontent.com') {
    return Boolean(parts[2]);
  }
  return false;
}

export function detectLegacyEmeraldThemeFields(settings = {}) {
  const fields = [];
  if (isLegacyBuiltinEmeraldThemeUrl(settings?.theme_url)) {
    fields.push('theme_url');
  }
  if (isLegacyBuiltinEmeraldThemeUrl(settings?.admin_theme)) {
    fields.push('admin_theme');
  }
  return fields;
}

export function getLegacyEmeraldThemeStatus(settings = {}) {
  const fields = detectLegacyEmeraldThemeFields(settings);
  return {
    legacy_emerald_theme_detected: fields.length > 0,
    legacy_emerald_theme_fields: fields
  };
}
