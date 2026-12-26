<script setup>
import { Icon } from '@iconify/vue'
import DependencyChips from './DependencyChips.vue'
import Switch from './Switch.vue'
import LockedControlGuard from './LockedControlGuard.vue'

defineProps({ id: String, icon: String, title: String, gate: Object, enabled: Boolean, show: Boolean, busy: Boolean })
defineEmits(['toggle'])
</script>

<template>
  <section :data-setting-id="id" :data-locked="gate.locked || undefined" class="min-w-0 rounded-xl border border-border bg-card p-4 text-xs sm:p-5">
    <LockedControlGuard :locked="gate.locked" :reason="gate.lockReason || ''"
      :action="gate.onLockAction" :action-label="gate.lockActionLabel">
      <div class="flex items-center justify-between gap-3">
        <span class="hidden size-8 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground sm:grid">
          <Icon :icon="icon" width="18" />
        </span>
        <div class="min-w-0 flex-1 space-y-1">
          <h3 class="text-sm font-semibold">{{ title }}</h3>
          <DependencyChips v-if="gate.depChips.length" :items="gate.depChips" />
        </div>
        <Switch :label="title" :checked="enabled" :disabled="busy || gate.locked" @toggle="$emit('toggle', $event)" />
      </div>
      <div class="cf-collapse-grid" :data-open="show && !gate.locked" :data-overflow="show && !gate.locked ? 'visible' : 'hidden'" :inert="!show || gate.locked">
        <div class="cf-collapse-inner">
          <div class="space-y-3 pt-3"><slot /></div>
        </div>
      </div>
    </LockedControlGuard>
  </section>
</template>
