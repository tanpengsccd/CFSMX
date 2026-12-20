// 新值（包括空字符串）优先。存储只读时仍用旧值，写入成功后再清理旧键，避免重置时复活。
export function readPreference(key, storage) {
  try {
    storage ??= globalThis.localStorage
    const value = storage?.getItem(key)
    if (value != null) return value
    const previous = key.replace(/^cfsmx(?=[:_])/, 'cfsm')
    if (previous === key) return null
    const legacy = storage?.getItem(previous)
    if (legacy == null) return null
    try {
      storage.setItem(key, legacy)
      storage.removeItem(previous)
    } catch { /* 只读模式 */ }
    return legacy
  } catch {
    return null
  }
}
