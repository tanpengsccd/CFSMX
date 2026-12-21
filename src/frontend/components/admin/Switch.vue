<script setup>
defineProps({ label: String, checked: Boolean, disabled: Boolean })
defineEmits(['toggle'])
</script>

<template>
  <button type="button" role="switch" :aria-label="label" :aria-checked="checked" :disabled="disabled"
    class="relative mx-2 my-3.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 motion-safe:transition-colors"
    :class="checked ? 'bg-emerald-700 dark:bg-emerald-400' : 'bg-input'" @click.stop="$emit('toggle', !checked)">
    <span class="size-3 rounded-full bg-white motion-safe:transition-transform dark:bg-slate-950"
      :class="{ 'translate-x-3': checked }" />
  </button>
</template>

<style scoped>
button::after { content: ""; position: absolute; inset: -14px -8px; }
</style>
