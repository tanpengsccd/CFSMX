<script setup>
import { t } from './i18n.js'
defineProps({ info: Object, compact: Boolean })
defineEmits(['manage'])
const mb = (bytes) => (bytes == null ? '—' : (bytes / 1048576).toFixed(1))
</script>
<template>
  <div
    class="space-y-1 text-xs leading-5 tabular-nums"
    :class="{
      'text-muted-foreground': info.level === 'normal',
      'rounded-lg bg-amber-500/10 p-3 text-amber-900 dark:text-amber-200': info.level === 'warning',
      'rounded-lg bg-red-500/10 p-3 text-red-800 dark:text-red-200': info.level === 'critical',
    }"
  >
    <strong v-if="info.level !== 'normal'">{{
      t(info.level === 'critical' ? 'archiveCritical' : 'archiveWarning')
    }}</strong>
    <p>
      D1 {{ mb(info.dbBytes) }} MB / 500 MB · {{ info.pct ?? '—' }}% · {{ t('archiveRows') }}
      {{ info.archiveRows }} (≈ {{ mb(info.archiveBytes) }} MB)
    </p>
    <template v-if="!compact">
      <div
        role="progressbar"
        aria-label="D1"
        :aria-valuenow="info.pct"
        class="h-2 overflow-hidden rounded-full bg-muted"
      >
        <div
          class="h-full"
          :class="
            info.level === 'normal'
              ? 'bg-emerald-600'
              : info.level === 'warning'
                ? 'bg-amber-600'
                : 'bg-red-600'
          "
          :style="{ width: Math.min(100, info.pct) + '%' }"
        />
      </div>
      <p v-if="info.earliestDay">{{ info.earliestDay }} – {{ info.latestDay }}</p>
    </template>
    <button v-else-if="info.level !== 'normal'" type="button" class="underline" @click="$emit('manage')">
      {{ t('navDatabase') }} →
    </button>
  </div>
</template>
