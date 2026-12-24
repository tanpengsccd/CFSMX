<script setup>
import { Icon } from '@iconify/vue'
import { computed } from 'vue'
import { adminSettingUrl, ddnsAddresses } from '../../utils/adminApi.js'
import { t } from './i18n.js'
import DependencyChips from './DependencyChips.vue'

const props = defineProps({ server: Object, issue: String, apiIndex: Number })
const ip = computed(() => ddnsAddresses(props.server))
</script>

<template>
  <div class="space-y-2 text-xs">
    <div v-if="issue" class="flex flex-wrap items-center gap-2 rounded-lg bg-amber-100 px-3 py-2 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
      <span class="inline-flex min-w-0 items-center gap-1.5"><Icon aria-hidden="true" icon="tabler:lock" width="15" class="shrink-0 text-muted-foreground" /> {{ t(issue) }}</span>
      <a class="inline-flex min-h-9 items-center font-semibold underline"
        :href="adminSettingUrl(apiIndex, 'cloudflare', issue === 'globalDdnsOff' ? 'cf_dns_enabled' : 'cloudflare_token')"
        target="_blank" rel="noopener noreferrer">{{ t('enableDdns') }} <Icon aria-hidden="true" icon="tabler:external-link" width="13" class="shrink-0" /></a>
    </div>
    <DependencyChips :items="[
      { label: 'A · ' + (ip.ipv4 || t('ddnsNoIpReported') + 'v4'), ok: !!ip.ipv4, tone: 'warning' },
      { label: 'AAAA · ' + (ip.ipv6 || t('ddnsNoIpReported') + 'v6'), ok: !!ip.ipv6, tone: 'warning' }
    ]" />
  </div>
</template>
