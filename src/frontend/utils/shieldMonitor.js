import { shallowReactive, watch } from 'vue'

// Only the active route owns subscriptions. Retain protection across route changes,
// but never keep a transport or a polling timer alive after its owner unmounts.
export const shields = shallowReactive(new Map())
const epochs = new Map()
export const shieldEpoch = index => epochs.get(index) || 0

export function observeShield(index, shield) {
  const previous = shields.get(index)
  const active = shield?.active === true
  if (active !== Boolean(previous)) epochs.set(index, shieldEpoch(index) + 1)
  if (!active) {
    shields.delete(index)
    return
  }
  const ttl = Math.min(300, Math.max(10, Number(shield.snapshotTtlSec) || 45))
  shields.set(index, { ...shield, snapshotTtlSec: ttl })
}

// One controller per API base. Dashboard modals reuse its all-node subscription.
export function monitorSite(index, { read, onSnapshot, onPause, connect }) {
  let socket
  let timer
  let closed = false
  let pending
  const current = () => shields.get(index)
  const stop = () => {
    clearTimeout(timer)
    socket?.close()
    socket = null
  }
  const schedule = () => {
    clearTimeout(timer)
    if (!closed && current() && !globalThis.document?.hidden) {
      timer = setTimeout(probe, current().snapshotTtlSec * 1000)
    }
  }
  // The browser hides a failed upgrade's HTTP status. Never start another
  // handshake until a credentialed business read has established live mode.
  async function probe() {
    if (closed || globalThis.document?.hidden) return false
    if (pending) return pending
    const epoch = shieldEpoch(index)
    pending = (async () => {
      try {
        const snapshot = await read()
        if (!snapshot || closed || globalThis.document?.hidden || epoch !== shieldEpoch(index)) return false
        if (current() || snapshot.shield?.active === true) onSnapshot(snapshot)
        observeShield(index, snapshot.shield)
        return !current()
      } catch {
        return false
      } finally {
        pending = null
        schedule()
      }
    })()
    return pending
  }
  const unwatch = watch(current, shield => {
    stop()
    if (closed || globalThis.document?.hidden) return
    if (shield) {
      onPause()
      schedule()
    } else {
      socket = connect({
        onShield: value => observeShield(index, value),
        probe
      })
    }
  }, { immediate: true, flush: 'sync' })
  return {
    close() {
      closed = true
      unwatch()
      stop()
    },
    updateIds(ids) { socket?.updateIds(ids) },
    get isConnected() { return Boolean(socket?.isConnected) }
  }
}
