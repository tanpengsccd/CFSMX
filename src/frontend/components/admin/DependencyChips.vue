<script setup>
import { Icon } from '@iconify/vue'
defineProps({ items: { type: Array, required: true } })
</script>

<template>
  <span class="flex min-w-0 flex-wrap gap-1.5 text-xs leading-5 font-medium">
    <span v-for="item in items" :key="item.label" class="inline-flex items-center gap-1 rounded-md px-2 py-0.5 wrap-anywhere"
      :class="item.ok ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
        : item.tone === 'warning' ? 'bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-200'
        : 'bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-200'">
      <Icon aria-hidden="true" :icon="item.ok ? 'tabler:check' : item.tone === 'warning' ? 'tabler:circle-dashed' : 'tabler:x'" width="13" class="shrink-0" />
      {{ item.label }}
    </span>
  </span>
</template>
