<script setup>
import { computed } from 'vue'

const props = defineProps({
  percentage: { type: Number, default: 0 },
  tone: { type: String, default: 'ok' },
  height: { type: Number, default: 4 }
})

const clamped = computed(() => {
  const n = Number(props.percentage)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, n))
})

const fillTone = computed(() => ({
  exhausted: 'danger', error: 'danger', warning: 'warn', success: 'ok', unlimited: 'neutral', info: 'neutral'
}[props.tone] || props.tone))
</script>

<template>
  <div
    data-progress-track
    class="w-full overflow-hidden rounded-full bg-muted"
    :style="{ height: `${height}px` }"
  >
    <div
      class="h-full rounded-full bg-[var(--t-line)] motion-safe:transition-[width] motion-safe:duration-200"
      :data-tone="fillTone"
      :style="{ width: `${clamped}%` }"
    />
  </div>
</template>
