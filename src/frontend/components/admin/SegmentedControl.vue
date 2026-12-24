<script setup>
import { Icon } from '@iconify/vue'
const props = defineProps({
  modelValue: { type: [String, Number, Boolean], default: '' },
  options: { type: Array, required: true }, // [{ value, label }]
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
  event.currentTarget.parentElement.children[next].focus()
}
</script>

<template>
  <div
    role="radiogroup"
    class="inline-flex max-w-full items-center gap-0.5 rounded-lg border border-input bg-muted/55 p-0.5"
    :class="[wrap ? 'flex-wrap' : 'flex-nowrap', disabled ? 'opacity-60' : '']"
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
      class="inline-flex items-center gap-1 rounded-md font-medium transition-colors whitespace-nowrap disabled:cursor-not-allowed"
      :class="[
        size === 'sm' ? 'h-7 px-2 text-[11px]' : 'h-8 px-2.5 text-xs',
        modelValue === opt.value
          ? 'bg-emerald-700 text-white shadow-xs dark:bg-emerald-400 dark:text-slate-950'
          : 'text-muted-foreground hover:bg-background/70 hover:text-foreground'
      ]"
      @click="selectOption(opt.value)"
    >
      {{ opt.label }}
      <Icon v-if="opt.icon" aria-hidden="true" :icon="opt.icon" width="13" class="shrink-0" />
    </button>
  </div>
</template>
