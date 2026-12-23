<script setup>
const props = defineProps({ label: String, checked: Boolean, disabled: Boolean })
const emit = defineEmits(['toggle'])
const model = defineModel({ type: Boolean, default: undefined })
function toggle() {
  const next = !(model.value ?? props.checked)
  if (model.value !== undefined) model.value = next
  emit('toggle', next)
}
</script>

<template>
  <button type="button" role="switch" :aria-label="label" :aria-checked="model ?? checked" :disabled="disabled"
    class="relative mx-2 my-3.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring motion-safe:transition-colors"
    :class="(model ?? checked) ? 'bg-emerald-600 dark:bg-emerald-500' : 'bg-input'" @click.stop="toggle">
    <span class="size-3 rounded-full bg-white motion-safe:transition-transform dark:bg-slate-950"
      :class="{ 'translate-x-3': model ?? checked }" />
  </button>
</template>

<style scoped>
button::after { content: ""; position: absolute; inset: -14px -8px; }
</style>
