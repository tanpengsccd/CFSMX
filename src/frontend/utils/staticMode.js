import { ref } from 'vue'

const meta = (name) =>
  globalThis.document
    ?.querySelector?.('meta[name="' + name + '"]')
    ?.getAttribute?.('content')
    ?.trim()
export const staticMode = meta('cfsmx-static-visitor') === '1'
const path = meta('cfsmx-snapshot-base')?.replace(/\/+$/, '')
export const snapshotBase =
  !/^\/(api|admin)(?:\/|$)/i.test(path) && /^\/[\w-]+(?:\/[\w-]+)*$/.test(path) ? path : '/snapshot'
export const snapshotGeneratedAt = ref(0)
export const snapshotTime = ref('')
export const snapshotRevision = ref(0)
export const refreshSnapshot = ref(null)
export const staticRedirect = (path) => staticMode && /^\/(admin|login)/i.test(path)
export const refreshMs = (config) =>
  1000 * Math.min(300, Math.max(30, Number(config?.static_refresh_sec) || 120))

let recent
let listRequest = 0
export const recentServers = () => recent && Date.now() - recent.at < 15000 ? recent : null
export async function snapshot(file, signal) {
  const baseUrl = location.origin
  const revision = file === 'servers' ? ++listRequest : 0
  try {
    const res = await fetch(snapshotBase + '/' + file + '.json', {
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-cache',
      signal: signal && AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000)
    })
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      return { status: res.status, error: 'unexpected_redirect', apiIndex: 0, baseUrl }
    }
    if (!res.ok) return { status: res.status, error: 'HTTP ' + res.status, apiIndex: 0, baseUrl }
    const data = await res.json()
    const result = { data, status: res.status, apiIndex: 0, baseUrl, at: Date.now() }
    if (file === 'servers' && revision === listRequest) {
      snapshotGeneratedAt.value = Date.parse(data.generatedAt) || 0
      recent = result
      snapshotTime.value = new Date(data.generatedAt).toLocaleTimeString([], { hour12: false })
    }
    return result
  } catch (err) {
    return { error: err.message, apiIndex: 0, baseUrl }
  }
}

export function historyFile(id) {
  const shard = recent?.data?.servers?.find(server => String(server.id) === String(id))?.historyShard
  return 'history/' + (Number.isSafeInteger(shard) && shard >= 0 ? 's' + shard : encodeURIComponent(id))
}
