<script setup>
defineOptions({ inheritAttrs: false })
defineProps({ title: String, description: String, disabled: Boolean })
const checked = defineModel({ type: Boolean, default: false })
</script>

<template>
  <component :is="title || description ? 'label' : 'span'" class="inline-flex shrink-0 items-center gap-2">
    <input v-bind="$attrs" v-model="checked" type="checkbox" class="peer sr-only" :disabled="disabled">
    <span aria-hidden="true" class="grid size-4 place-items-center rounded-md border border-input bg-card text-white peer-checked:border-transparent peer-checked:bg-emerald-600 dark:peer-checked:bg-emerald-500 peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-disabled:cursor-not-allowed peer-disabled:opacity-50">
      <svg v-if="checked" width="14" height="14" viewBox="0 0 16 16" fill="none">
        <path d="M3 8l3 3 7-7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </span>
    <span v-if="title || description">{{ title }}
      <span v-if="description" class="block text-xs text-muted-foreground">{{ description }}</span>
    </span>
  </component>
</template>
