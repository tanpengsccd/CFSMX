<script setup>
import { Icon } from '@iconify/vue'
import { computed, inject } from 'vue'
import { buildAdminEntryUrl, hasMultipleApiBases } from '../utils/config.js'
import { t } from '../utils/i18n.js'
import { shields } from '../utils/shieldMonitor.js'

const props = defineProps({ apiIndex: Number })
const { visitorOnly } = inject('appState')
const sites = computed(() => [...shields].filter(([index]) => props.apiIndex == null || props.apiIndex === index))
</script>

<template>
  <div v-if="sites.length" role="status" class="divide-y divide-emerald-500/20 rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 text-xs text-emerald-800 dark:text-emerald-200">
    <div v-for="[index, shield] in sites" :key="index" class="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 py-1">
      <Icon icon="tabler:shield-check" width="17" class="shrink-0" />
      <strong>
        <template v-if="hasMultipleApiBases()">{{ t('siteNumber') }} {{ index + 1 }} · </template>
        {{ t(shield.mode === 'always_static' ? 'shieldSaving' : 'shieldProtect') }}
      </strong>
      <span class="tabular-nums">{{ t('shieldRefresh', { n: shield.snapshotTtlSec }) }}</span>
      <template v-if="!visitorOnly">
        <span class="hidden text-muted-foreground sm:inline">· {{ t('shieldLive') }}</span>
        <a class="ml-auto inline-flex min-h-8 items-center gap-1 font-semibold hover:underline" :href="buildAdminEntryUrl({ apiIndex: index })" target="_blank" rel="noopener noreferrer" :title="t('shieldLive')">
          {{ t('shieldLogin') }} <Icon aria-hidden="true" icon="tabler:external-link" width="13" class="shrink-0" />
        </a>
      </template>
    </div>
  </div>
</template>
