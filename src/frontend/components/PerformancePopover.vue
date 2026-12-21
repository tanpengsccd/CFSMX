<script setup>
import ControlIcon from './ui/ControlIcon.vue'
import { usePerformanceSettings } from '../composables/usePerformanceSettings.js'
import { t } from '../utils/i18n.js'

const { isLightweightMode } = usePerformanceSettings()
</script>

<template>
  <button type="button" role="switch" :aria-checked="isLightweightMode"
    :aria-label="t('perfLightweight')" :title="t('perfLightweight')"
    class="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted aria-checked:bg-accent aria-checked:text-accent-foreground lg:w-auto lg:gap-1.5 lg:px-2"
    @click="isLightweightMode = !isLightweightMode">
    <ControlIcon name="bolt" />
    <span class="hidden lg:inline">{{ t('perfLightweight') }}</span>
  </button>
</template>
