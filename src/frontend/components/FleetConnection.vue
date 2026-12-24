<script setup>
import { computed } from 'vue'
import { clock, connectedCount, retryFleet, sources } from '../composables/useFleetConnection.js'
import { usePopover } from '../composables/usePopover.js'
import { shields } from '../utils/shieldMonitor.js'
import { t } from '../utils/i18n.js'
import { formatDateTime } from '../utils/time.js'

const { root, panel, open, narrow } = usePopover()
const snapshot = computed(() => Math.max(...sources.value.map(s => s.lastSuccess || 0), 0))
const age = computed(() => Math.max(0, Math.floor((clock.value - snapshot.value) / 60000)))
const tone = computed(() => connectedCount.value === sources.value.length ? 'ok' : 'warn')
</script>

<template>
  <div ref="root" class="relative shrink-0 text-xs tabular-nums">
    <button type="button" class="cf-status" :data-tone="tone" :aria-expanded="open" aria-live="polite" @click="open = !open">
      {{ connectedCount ? t('fleetLive') + ' ' + connectedCount + '/' + sources.length
        : sources.every(s => shields.has(s.index)) ? t('shieldStatic') : snapshot ? t('snapshotAge', { n: age }) : t('wsDisconnected') }}
    </button>
    <Teleport to="body" :disabled="!narrow">
      <div v-if="open" ref="panel" class="cf-popover absolute left-0 top-full z-40 w-72 space-y-2 rounded-xl border border-border bg-popover p-3 text-xs text-foreground shadow-lg dark:shadow-black/50">
        <div class="flex items-center justify-between">
          <strong>{{ t('sourceStatus') }}</strong>
          <button type="button" @click="open = false">{{ t('close') }}</button>
        </div>
        <div v-for="s in sources" :key="s.index" class="grid gap-1 border-t border-border pt-2">
          <div class="flex items-center justify-between gap-2">
            <span class="wrap-anywhere">{{ t('siteNumber') }} {{ s.index + 1 }} · {{ s.name }}</span>
            <span class="cf-status shrink-0" :data-tone="s.connected ? 'ok' : 'warn'">{{ t(shields.has(s.index) ? 'shieldStatic' : s.connected ? 'fleetLive' : 'wsDisconnected') }}</span>
          </div>
          <span>{{ t('lastSuccess') }} · {{ formatDateTime(s.lastSuccess) }}</span>
        </div>
        <button type="button" class="w-full rounded-lg bg-muted p-2 font-semibold" @click="retryFleet?.()">{{ t('reconnectFleet') }}</button>
      </div>
    </Teleport>
  </div>
</template>
