<script setup>
import { Icon } from '@iconify/vue'
const props = defineProps({
  modelValue: { type: [String, Number, Boolean], default: '' },
  options: { type: Array, required: true }, // [{ value, label, icon? }]
  ariaLabel: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  size: { type: String, default: 'md' }, // 'sm' | 'md'
  wrap: { type: Boolean, default: true }
})

const emit = defineEmits(['update:modelValue'])

const selectOption = (value) => {
  if (!props.disabled) {
    emit('update:modelValue', value)
  }
}
function move(event, index) {
  if (props.disabled || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault()
  const delta = ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1
  const next = (index + delta + props.options.length) % props.options.length
  selectOption(props.options[next].value)
  event.currentTarget.parentElement?.children?.[next]?.focus?.()
}
</script>

<template>
  <div
    role="radiogroup"
    :aria-label="ariaLabel || undefined"
    class="cf-segmented inline-flex w-fit max-w-full items-center gap-0.5 rounded-lg border border-input bg-muted/55 p-0.5"
    :class="[
      size === 'sm' ? 'min-h-8' : 'min-h-9',
      wrap ? 'flex-wrap' : 'flex-nowrap',
      disabled ? 'opacity-60' : ''
    ]"
  >
    <button
      v-for="(opt, index) in options"
      :key="String(opt.value)"
      type="button"
      role="radio"
      :aria-checked="modelValue === opt.value"
      :disabled="disabled"
      :tabindex="modelValue === opt.value || (!index && !options.some(item => item.value === modelValue)) ? 0 : -1"
      @keydown="move($event, index)"
      class="cf-segmented-btn inline-flex items-center justify-center gap-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap disabled:cursor-not-allowed"
      :class="[
        size === 'sm' ? 'h-[26px] px-2' : 'h-[30px] px-2.5',
        modelValue === opt.value
          ? 'bg-emerald-700 text-white shadow-xs dark:bg-emerald-400 dark:text-slate-950'
          : 'text-muted-foreground hover:bg-background/70 hover:text-foreground'
      ]"
      @click="selectOption(opt.value)"
    >
      <span>{{ opt.label }}</span>
      <Icon v-if="opt.icon" aria-hidden="true" :icon="opt.icon" width="13" class="shrink-0" />
    </button>
  </div>
</template>

<style scoped>
@media (max-width: 767.98px), (pointer: coarse) {
  .cf-segmented-btn {
    min-height: 44px;
    padding-inline: 12px;
  }
}
</style>
