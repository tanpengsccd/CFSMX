export const imageFields = ['custom_bg', 'custom_bg_mobile', 'favicon'];

// 同时适用于 HTML 属性和内联 CSS。拒绝浏览器可能折叠或重新解释的分隔符。
export function safeImageUrl(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f-\x9f<>()"'\\;]|(?:javascript|data):/i.test(value)) return '';
  const url = value.trim();
  if (/^\/(?!\/)/.test(url)) return url;
  if (!/^https?:\/\/[^/]/i.test(url)) return '';
  try {
    const parsed = new URL(url);
    return parsed.hostname && !parsed.username && !parsed.password ? url : '';
  } catch { return ''; }
}

export function filterImportedAppearance(patch, includeCustomCode) {
  const ignored = [];
  for (const key of Object.keys(patch)) {
    const code = key === 'custom_head' || key === 'custom_script';
    const unsafe = imageFields.includes(key) && patch[key] !== '' && !safeImageUrl(patch[key]);
    if ((code && includeCustomCode !== true) || unsafe) {
      delete patch[key];
      ignored.push(key);
    }
  }
  return ignored;
}
