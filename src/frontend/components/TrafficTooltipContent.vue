<script setup>
import { computed } from 'vue'
import { formatBytes } from '../utils/format.js'
import { currentLang, t } from '../utils/i18n.js'
import { formatShortDate } from '../utils/time.js'
import { formatDaysLeft, formatEstimatedDays } from '../utils/trafficForecast.js'

const props = defineProps({
  forecast: { type: Object, required: true }
})

const calcLabel = computed(() => {
  switch (props.forecast.calcType) {
    case 'ul': return t('trafficCalcUp')
    case 'dl': return t('trafficCalcDown')
    case 'max': return t('trafficCalcMax')
    default: return t('trafficCalcTotal')
  }
})

const forecastText = computed(() => {
  const fc = props.forecast
  if (!fc.hasLimit) return t('trafficUnlimited')
  if (fc.overageBytes) return t('quotaOver') + ' +' + formatBytes(fc.overageBytes)
  if (fc.status === 'exhausted') return t('trafficExhausted')
  if (fc.estimatedUsableDays === Infinity) return `${t('trafficEnough')} (${t('trafficNoUsage')})`
  const est = formatEstimatedDays(fc.estimatedUsableDays, currentLang.value)
  return fc.willExceedBeforeReset
    ? `${est} · ${t('trafficWillExceed')}`
    : `${est} · ${t('trafficEnough')}`
})

const forecastToneClass = computed(() => ({
  exhausted: 'text-[var(--cf-danger-text)]', danger: 'text-[var(--cf-danger-text)]',
  warn: 'text-[var(--cf-warn-text)]', ok: 'text-[var(--cf-ok-text)]'
}[props.forecast.status]))
</script>

<template>
  <div class="w-72 max-w-full wrap-anywhere space-y-1.5 text-[11px] leading-relaxed tabular-nums">
    <div class="flex items-center justify-between border-b border-border/60 pb-1 font-semibold text-foreground">
      <span>{{ t('trafficTitle') }}</span>
      <span v-if="forecast.hasLimit" :class="forecastToneClass">
        {{ forecast.usagePercent.toFixed(1) }}%
      </span>
    </div>

    <div class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-0.5">
      <span class="text-muted-foreground">{{ t('trafficUsed') }}</span>
      <span class="text-right font-medium">
        {{ formatBytes(forecast.usedBytes) }}
        <template v-if="forecast.hasLimit"> / {{ formatBytes(forecast.limitBytes) }}</template>
      </span>

      <span class="text-muted-foreground">{{ t('trafficRemaining') }}</span>
      <span class="text-right font-medium">
        {{ forecast.hasLimit ? formatBytes(forecast.remainingBytes) : t('trafficUnlimited') }}
      </span>

      <span class="text-muted-foreground">{{ t('trafficUpload') }} / {{ t('trafficDownload') }}</span>
      <span class="text-right text-muted-foreground">
        ↑ {{ formatBytes(forecast.txMonthly) }} · ↓ {{ formatBytes(forecast.rxMonthly) }}
      </span>

      <span class="text-muted-foreground">{{ t('trafficCalcType') }}</span>
      <span class="text-right text-muted-foreground">{{ calcLabel }}</span>

      <span class="text-muted-foreground">{{ t('trafficResetDay') }}</span>
      <span class="text-right">
        {{ t('trafficResetDayFmt', { day: forecast.resetDay }) }} ({{ formatShortDate(forecast.nextResetAt) }})
      </span>

      <span class="text-muted-foreground">{{ t('trafficDaysUntilReset') }}</span>
      <span class="text-right">{{ formatDaysLeft(forecast.daysUntilReset, currentLang) }}</span>

      <span class="text-muted-foreground">{{ t('trafficDailyAvg') }}</span>
      <span class="text-right">{{ formatBytes(forecast.dailyAvgBytes) }}/{{ t('trafficDayUnit') }}</span>

      <span class="text-muted-foreground">{{ t('trafficForecast') }}</span>
      <span class="text-right" :class="forecastToneClass">{{ forecastText }}</span>

      <template v-if="forecast.hasLimit && forecast.willExceedBeforeReset && forecast.estimatedExhaustAt">
        <span class="text-muted-foreground">{{ t('trafficExhaustDate') }}</span>
        <span class="text-right font-medium text-rose-500 dark:text-rose-400">
          {{ formatShortDate(forecast.estimatedExhaustAt) }}
        </span>
      </template>
    </div>

    <div
      v-if="forecast.isResetDaySmoothed"
      class="border-t border-border/50 pt-1 text-[10px] text-muted-foreground"
    >
      {{ t('trafficSmoothedNote') }}
    </div>
  </div>
</template>
