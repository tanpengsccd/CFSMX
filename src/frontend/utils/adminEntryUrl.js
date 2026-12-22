/**
 * Gen-2 entry normalization:
 * When loaded at /admin (via Worker serving admin.html), normalize empty/root/admin hashes
 * to /admin#/admin while preserving query params (?edit=<id>&apiIndex=<n>&tab=<tab>)
 * AND preserving explicit non-root SPA hash routes such as #/server/:id on reload/deep-link.
 */
export function resolveNormalizedAdminEntryTarget(pathname = '', search = '', hash = '') {
  if (!isAdminPath(pathname)) return null
  const rawHash = String(hash || '')
  // 旧书签可能仅包含安全页锚点，保留外层的账号索引。
  const security = /^#(?:\/?admin#|\/)?security(?:#([\w-]+))?$/.exec(rawHash)
  if (security) {
    const query = new URLSearchParams(search)
    query.set('tab', 'settings')
    query.set('section', 'cloudflare')
    query.set('focus', security[1] || 'sec_report')
    return `${ADMIN_ENTRY_URL}?${query}`
  }
  const isEmptyOrRootHash =
    rawHash === '' ||
    rawHash === '#' ||
    rawHash === '#/' ||
    /^#\/?\?/.test(rawHash)
  const adminHashMatch = /^#\/?admin(\?.*)?$/.exec(rawHash)

  if (!isEmptyOrRootHash && !adminHashMatch && /^#\/server\/[^/?]+(?:\?.*)?$/.test(rawHash)) {
    return null
  }

  const rootQueryMatch = /^#\/?(\?.*)$/.exec(rawHash)
  const suffix = adminHashMatch?.[1] || rootQueryMatch?.[1] || search || ''
  const target = `${ADMIN_ENTRY_URL}${suffix}`
  return target !== `${pathname}${search}${rawHash}` ? target : null
}

export const ADMIN_ENTRY_URL = '/admin#/admin'
export const isAdminPath = path => path === '/admin' || path?.startsWith('/admin/') === true
export const resolveAdminEntryUrl = ({ pathname, search, hash }) =>
  resolveNormalizedAdminEntryTarget(pathname, search, hash)

export function normalizeAdminEntryUrl() {
  if (typeof window === 'undefined') return
  const target = resolveAdminEntryUrl(window.location)
  if (target) window.history.replaceState(null, '', target)
}
