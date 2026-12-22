import { staticMode, snapshotGeneratedAt } from '../utils/staticMode.js'
import { computed, ref, shallowRef } from 'vue'

// One mounted dashboard publishes its sources to the header (or embedded toolbar).
export const sources = ref([])
export const retryFleet = shallowRef(null)
export const clock = ref(Date.now())
export const connectedCount = computed(() => sources.value.filter(s => s.connected).length)

export function observeSource(site, connected, now) {
  if (!site) return
  // After automatic reconnect, keep the last view until fresh telemetry arrives.
  if (!connected && site.connected) {
    site.snapshotAt = now
    site.awaitingSample = true
  }
  site.connected = connected && !site.awaitingSample
}

export function sourceClock(site, now) {
  if (staticMode && snapshotGeneratedAt.value) return snapshotGeneratedAt.value
  return site?.connected || !site?.snapshotAt ? now : site.snapshotAt
}
