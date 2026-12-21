<script setup>
import { computed, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { buildCloudflareTokenTemplateUrl } from '../../utils/adminApi.js'
import {
  USER_TOKEN_MANUAL_VERIFY_FEATURES,
  consoleGroups,
  features,
  permissions,
  templateKeys,
  upgradeFeatures
} from './cloudflare.js'
import { t } from './i18n.js'

const props = defineProps({ report: Object, target: { type: String, default: null } })
defineEmits(['open', 'close'])
const open = computed(() => props.target !== null)
const selected = ref([...features])
const needsManualVerify = key => USER_TOKEN_MANUAL_VERIFY_FEATURES.includes(key)

watch(() => props.target, target => {
  if (target) selected.value = upgradeFeatures(props.report, target)
}, { immediate: true })

const rows = computed(() => {
  const keys = templateKeys({ features: selected.value })
  return features.filter(key => keys.includes(permissions[key]))
})
const hasManualVerifyRows = computed(() => rows.value.some(needsManualVerify))
const url = computed(() => buildCloudflareTokenTemplateUrl({ features: selected.value }))
</script>

<template>
  <div data-setting-id="cf_wizard" class="rounded-xl border border-input" @reveal-setting="!open && $emit('open')"
    @keydown.esc.stop="$emit('close')">
    <button type="button" data-focus-anchor class="flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-muted"
      :aria-expanded="open" aria-controls="token-options" @click="$emit(open ? 'close' : 'open')">
      <Icon icon="tabler:wand" width="20" class="shrink-0" />
      <span class="flex-1">
        <strong class="block text-sm">{{ t('cfCreateTokenBtn') }}</strong>
        <span class="mt-1 block text-muted-foreground">{{ t('wizardHint') }}</span>
      </span>
      <Icon icon="tabler:chevron-down" width="18" class="cf-chevron shrink-0" />
    </button>
    <div id="token-options" class="cf-collapse-grid" :data-open="open" :inert="!open">
      <div class="cf-collapse-inner">
        <div class="space-y-3 border-t border-border p-3 sm:p-4">
          <div class="flex flex-wrap items-center gap-2">
            <span class="mr-auto text-xs font-medium text-muted-foreground">{{ t('userTokenHint') }}</span>
            <button type="button" class="action" @click="selected = [...features]">{{ t('allFeatures') }}</button>
            <button v-if="report" type="button" class="action" @click="selected = upgradeFeatures(report)">{{ t('upgradeFeatures') }}</button>
          </div>
          <div class="grid gap-2 sm:grid-cols-2">
            <label v-for="key in features" :key="key" class="flex items-center gap-3 rounded-lg border p-3"
              :class="[selected.includes(key) ? 'border-emerald-600 bg-accent' : 'border-border',
                target === key ? 'ring-2 ring-ring' : '', key === 'zones' ? 'cursor-not-allowed' : 'cursor-pointer']">
              <Icon v-if="key === 'zones'" icon="tabler:lock" width="16" class="shrink-0" />
              <input v-else type="checkbox" v-model="selected" :value="key">
              <span>{{ t('feature_' + key) }}
                <span v-if="report?.missingKeys?.includes(permissions[key]) || (key === 'turnstile' && report?.capabilities?.turnstile?.unsupportedByAccountToken)"
                  class="text-rose-800 dark:text-rose-200"> · {{ t('status_denied') }}</span>
                <span class="mt-1 block font-normal text-muted-foreground">
                  {{ key === 'workers_routes' ? 'DNS · Edit + ' : '' }}{{ consoleGroups[key].slice(1).join(' · ') }}
                </span>
              </span>
            </label>
          </div>
          <table class="w-full text-left" aria-live="polite">
            <thead class="bg-muted text-muted-foreground">
              <tr><th v-for="label in ['scopeColumn', 'groupColumn', 'levelColumn']" :key="label" class="p-2 font-medium">{{ t(label) }}</th></tr>
            </thead>
            <tbody>
              <tr v-for="key in rows" :key="key" class="border-b border-border">
                <td class="px-2 py-1.5">{{ consoleGroups[key][0] }}</td>
                <td class="px-2 py-1.5">
                  <span>{{ consoleGroups[key][1] }}</span>
                  <span v-if="key === 'turnstile'" class="ml-1 text-muted-foreground">{{ t('turnstileGroupAlias') }}</span>
                </td>
                <td class="px-2 py-1.5">
                  <span class="inline-flex flex-wrap items-center gap-1.5">
                    <span>{{ consoleGroups[key][2] }}</span>
                    <span v-if="needsManualVerify(key)" data-manual-verify-badge
                      class="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-950 dark:bg-amber-950 dark:text-amber-200">
                      {{ t('manualVerifyBadge') }}
                    </span>
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
          <p class="hint leading-5">{{ t('manualHint') }} {{ t('scopeHint') }}</p>
          <div class="flex flex-wrap items-center gap-3">
            <a :href="url" class="action !border-transparent !bg-emerald-700 !text-white hover:!bg-emerald-800 dark:!bg-emerald-400 dark:!text-slate-950"
              target="_blank" rel="noopener noreferrer">{{ t('goCreate') }} ↗</a>
            <span v-if="hasManualVerifyRows" data-manual-verify-tip class="text-xs leading-5 text-amber-900 dark:text-amber-200">
              {{ t('manualVerifyActionTip', { count: rows.length }) }}
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
