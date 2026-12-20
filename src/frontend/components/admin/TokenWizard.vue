<script setup>
import { computed, ref } from 'vue'
import { buildCloudflareTokenTemplateUrl } from '../../utils/adminApi.js'
import { features, permissions, templateKeys, upgradeFeatures } from './cloudflare.js'
import { t } from './i18n.js'

const props = defineProps({ accountId: String, report: Object, target: String })
defineEmits(['close'])
const selected = ref(props.target ? upgradeFeatures(props.report, props.target) : [...features])
const tags = computed(() => templateKeys({ features: selected.value }))
const url = computed(() => buildCloudflareTokenTemplateUrl({ accountId: props.accountId, features: selected.value }))
const labels = {
  zones: 'Zone · Read',
  analytics: 'Account Analytics · Read',
  dns: 'DNS · Edit',
  turnstile: 'Turnstile · Edit',
  waf: 'Zone WAF · Edit',
  workers_routes: 'DNS · Edit + Workers Routes · Edit'
}
</script>

<template>
  <div class="space-y-3 rounded-xl border border-input p-3" @keydown.esc.stop="$emit('close')">
    <div class="flex flex-wrap items-center gap-2">
      <button type="button" class="action" @click="selected = [...features]">{{ t('allFeatures') }}</button>
      <button v-if="report" type="button" class="action" @click="selected = upgradeFeatures(report)">{{ t('upgradeFeatures') }}</button>
      <button type="button" class="action ml-auto" @click="$emit('close')">{{ t('close') }}</button>
    </div>
    <div class="grid gap-2 sm:grid-cols-2">
      <label v-for="key in features" :key="key" class="flex items-center gap-3 rounded-lg border p-3"
        :class="[selected.includes(key) ? 'border-emerald-600 bg-accent' : 'border-border',
          target === key ? 'ring-2 ring-ring' : '', key === 'zones' ? 'cursor-not-allowed' : 'cursor-pointer']">
        <input type="checkbox" v-model="selected" :value="key" :disabled="key === 'zones'">
        <span>{{ t('feature_' + key) }}
          <span v-if="report?.missingKeys?.includes(permissions[key])" class="text-rose-800 dark:text-rose-200"> · {{ t('status_denied') }}</span>
          <span class="mt-1 block font-normal text-muted-foreground">{{ labels[key] }}</span>
        </span>
      </label>
    </div>
    <div class="flex flex-wrap gap-1.5" aria-live="polite">
      <code v-for="key in tags" :key="key" class="rounded-md bg-muted px-2 py-1">{{ key }}</code>
    </div>
    <p class="hint">{{ t('scopeHint') }}</p>
    <a :href="url" class="action" target="_blank" rel="noopener noreferrer">{{ t('goCreate') }} ↗</a>
  </div>
</template>
