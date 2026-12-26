<script setup>
import { t } from './i18n.js'
import CollapsibleSection from './CollapsibleSection.vue'
import LockedControlGuard from './LockedControlGuard.vue'
import SegmentedControl from './SegmentedControl.vue'
import SelectMenu from '../ui/SelectMenu.vue'
import { jumpToSetting } from './settingFocus.js'

defineProps({ gate: Object })
const rules = defineModel({ type: Array, required: true })
const metrics = { cpu: 'CPU %', ram: 'RAM %', disk: 'Disk %', netIn: '↓ Mbps', netOut: '↑ Mbps', tcpConn: 'TCP', udpConn: 'UDP' }
const metricOptions = Object.entries(metrics).map(([value, label]) => ({ value, label }))
function add() {
  rules.value = [...rules.value, {
    id: 'rule_' + Date.now(), name: '', metric: 'cpu', threshold: '80', servers: [], intervalMinutes: '5', mode: 'average'
  }]
}
</script>

<template>
  <CollapsibleSection id="resource_alert_rules" v-bind="gate" icon="tabler:activity-heartbeat" :title="t('resourceTitle')" :subtitle="t('resourceSub')"
    :tone="gate.locked ? 'warning' : rules.length ? 'on' : 'neutral'" :badge="rules.length + '/20'">
    <LockedControlGuard :locked="gate.locked" :reason="t('notifLockNeedChannel')" :action-label="t('goChannels')" :action="() => jumpToSetting('notif_channels')">
      <div v-for="(rule, i) in rules" :key="rule.id" class="mb-4 space-y-3 border-b border-border pb-4">
        <div class="flex items-center justify-between gap-2">
          <input v-model.trim="rule.name" class="setting-input !mt-0" :aria-label="t('ruleName')" :placeholder="t('ruleName')" maxlength="64">
          <button type="button" class="action shrink-0" @click="rules.splice(i,1)">{{ t('deleteBtn') }}</button>
        </div>
        <div class="grid items-end gap-3 sm:grid-cols-3">
          <div class="space-y-1">
            <span class="block">{{ t('metricLabel') }}</span>
            <SelectMenu v-model="rule.metric" full-width :aria-label="t('metricLabel')" :options="metricOptions" />
          </div>
          <label>{{ t('thresholdLabel') }}<input v-model="rule.threshold" class="setting-input" type="number" required
            :min="rule.metric.endsWith('Conn') ? 1 : 0.01" :step="rule.metric.endsWith('Conn') ? 1 : 0.01"
            :max="rule.metric.endsWith('Conn') ? 10000000 : rule.metric.startsWith('net') ? 100000 : 100"></label>
          <label>{{ t('windowLabel') }}<input v-model="rule.intervalMinutes" class="setting-input" type="number" min="5" max="10" required></label>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <SegmentedControl v-model="rule.mode" :options="[{ value:'average', label:t('averageMode') }, { value:'continuous', label:t('continuousMode') }]" />
          <span class="hint">{{ t('allNodes') }}</span>
          <span v-if="rule.servers?.length" class="hint">{{ t('legacyScope', { n: rule.servers.length }) }}</span>
        </div>
      </div>
      <button v-if="rules.length < 20" type="button" class="action" @click="add">{{ t('addRule') }}</button>
      <span class="hint">{{ t('helpResource') }}</span>
    </LockedControlGuard>
  </CollapsibleSection>
</template>
