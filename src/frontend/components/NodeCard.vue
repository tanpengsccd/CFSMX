<script setup>
import { Icon } from '@iconify/vue'
import { computed } from 'vue'
import { toHiddenSet } from '../../shared/guestHiddenMetrics.js'
import { t } from '../utils/i18n.js'
import { hostActivation } from '../utils/viewport.js'
import NodeExpansion from './NodeExpansion.vue'
import NodeMetrics from './NodeMetrics.vue'

const props = defineProps({
  server: { type: Object, required: true },
  isLoggedIn: Boolean,
  latencyWindow: String,
  guestView: { type: Boolean, default: false },
  guestHiddenMetrics: { type: Array, default: () => [] }
})
const expandedKey = defineModel('expandedKey', { type: String, default: '' })
const emit = defineEmits(['select-node', 'edit-server', 'open-ping'])
const activation = hostActivation()
const expanded = computed(() => expandedKey.value === props.server._key)
const m = computed(() => props.server._metrics)
const hiddenSet = computed(() => props.guestView ? toHiddenSet(props.guestHiddenMetrics?.length ? props.guestHiddenMetrics : props.server?.sysConfig?.guest_hidden_metrics) : new Set())
const subtitle = computed(() => [
  !hiddenSet.value.has('location') ? props.server.region : '',
  props.server.server_group
].filter(Boolean).join(' · '))
</script>

<template>
  <article v-on="activation" :data-node="server._key" :data-tone="m.tone"
    class="cf-unit cf-card min-w-0 rounded-xl border border-border text-xs">
    <div class="flex min-w-0 items-center gap-1">
      <button type="button" data-host class="block w-full min-w-0 flex-1 text-left" @click="emit('select-node', server)">
        <strong class="line-clamp-2 wrap-anywhere text-base leading-5">{{ server.name }}</strong>
        <span v-if="subtitle" class="block truncate">{{ subtitle }}</span>
      </button>
      <div class="max-w-[45%] shrink-0 text-right">
        <span class="cf-status whitespace-nowrap"><span class="mr-1 inline-block size-1.5 rounded-full bg-current align-middle" aria-hidden="true" />{{ t(m.state) }}</span>
        <span v-if="!m.online && m.report" class="mt-1 block">{{ t('lastSeenMinutes', { n: m.age }) }}</span>
      </div>
    </div>
    <NodeMetrics :latency-window="latencyWindow" :server="server" :guest-view="guestView" :guest-hidden-metrics="guestHiddenMetrics" @open-ping="emit('open-ping', server)" />
    <div class="cf-card-actions flex flex-wrap items-center justify-between gap-1 border-t border-border">
      <button type="button" data-host class="inline-flex items-center gap-1" @click="emit('select-node', server)">{{ t('rowDetail') }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></button>
      <button v-if="isLoggedIn" type="button" @click="emit('edit-server', server)">{{ t('editNode') }}</button>
      <button type="button" class="inline-flex cursor-pointer items-center gap-1" :aria-expanded="expanded" :aria-controls="'more-' + server._key"
        @click="expandedKey = expanded ? '' : server._key">
        {{ expanded ? t('close') : t('moreMetrics') }}
        <Icon aria-hidden="true" icon="tabler:chevron-down" width="14" class="cf-chevron" />
      </button>
    </div>
    <NodeExpansion v-if="expanded" :id="'more-' + server._key" :server="server" :latency-window="latencyWindow" :guest-view="guestView" :guest-hidden-metrics="guestHiddenMetrics"
      @open-ping="emit('open-ping', server)" />
  </article>
</template>
