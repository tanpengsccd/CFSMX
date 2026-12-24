<script setup>
import { Icon } from '@iconify/vue'
import { computed, nextTick, ref } from 'vue'
import { isValidFqdn, parseDdnsDomains } from '../../utils/adminApi.js'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { t } from '../../utils/i18n.js'

const props = defineProps({
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  morePlaceholder: String,
  validateList: Function, invalidLabel: String,
  validate: { type: Function, default: isValidFqdn },
  label: String,
  hint: String,
  protectedHosts: { type: Array, default: () => [] },
  lockReason: String,
  disabled: { type: Boolean, default: false }
})

const emit = defineEmits(['update:modelValue', 'validation-error'])

const inputRef = ref(null)
const draft = defineModel('draft', { type: String, default: '' })
const composing = ref(false)
const invalidHint = ref('')

const protectedSet = computed(() => new Set(parseDdnsDomains(props.protectedHosts)))
const domains = computed(() => [...new Set([...parseDdnsDomains(props.modelValue), ...protectedSet.value])])

const commitDraft = () => {
  if (props.disabled || composing.value) return false
  const raw = draft.value.trim()
  if (!raw) {
    invalidHint.value = ''
    return true
  }
  const incoming = parseDdnsDomains(raw)
  const invalid = incoming.filter(d => !props.validate(d))
  if (invalid.length > 0 || props.validateList && !props.validateList(incoming.join(','))) {
    invalidHint.value = props.invalidLabel || `${t('ddnsInvalidFqdn')}: ${invalid.join(', ')}`
    emit('validation-error', invalidHint.value)
    return false
  }
  invalidHint.value = ''
  const merged = [...domains.value]
  for (const d of incoming) {
    if (!merged.includes(d)) merged.push(d)
  }
  emit('update:modelValue', merged.join(','))
  draft.value = ''
  return true
}

const removeDomain = (target) => {
  if (props.disabled) return
  if (protectedSet.value.has(target)) return showAdminToast(props.lockReason, 'error')
  const next = domains.value.filter(d => d !== target)
  emit('update:modelValue', next.join(','))
}

const handleKeydown = (e) => {
  if (props.disabled || e.isComposing || composing.value || e.keyCode === 229) return
  if (e.key === 'Enter' || /^[,;，；\s]$/.test(e.key)) {
    if (draft.value.trim()) {
      e.preventDefault()
      commitDraft()
    } else if (e.key === 'Enter') {
      e.preventDefault()
    }
    return
  }
  if (e.key === 'Backspace' && !draft.value && domains.value.length > 0) {
    removeDomain(domains.value[domains.value.length - 1])
  }
}

const handlePaste = async (e) => {
  if (props.disabled || composing.value) return
  const pasted = e.clipboardData?.getData('text') || ''
  if (pasted.trim()) {
    e.preventDefault()
    draft.value = draft.value ? `${draft.value},${pasted}` : pasted
    await nextTick()
    commitDraft()
  }
}

defineExpose({
  commitDraft,
  focus: () => inputRef.value?.focus()
})
</script>

<template>
  <div class="space-y-1.5">
    <div
      class="flex min-h-[76px] flex-wrap content-start items-center gap-1.5 rounded-xl border border-input bg-background px-2.5 py-2 transition-colors focus-within:border-emerald-500"
      :class="disabled ? 'opacity-60' : 'cursor-text'"
      @click="inputRef?.focus()"
    >
      <span
        v-for="fqdn in domains"
        :key="fqdn"
        class="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-muted/70 px-2 py-0.5 font-mono text-xs font-medium text-foreground"
      >
        <span class="wrap-anywhere">{{ fqdn }}</span>
        <button v-if="protectedSet.has(fqdn)" type="button" :aria-label="fqdn + ' · ' + lockReason"
          class="inline-flex size-8 shrink-0 cursor-not-allowed items-center justify-center rounded text-amber-800 dark:text-amber-200"
          @click.stop="removeDomain(fqdn)">
          <Icon icon="tabler:lock" width="14" />
        </button>
        <button
          v-else-if="!disabled"
          type="button"
          class="inline-flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-rose-500/15 hover:text-rose-500"
          :aria-label="`Remove ${fqdn}`"
          @click.stop="removeDomain(fqdn)"
        >
          <Icon icon="tabler:x" width="11" height="11" />
        </button>
      </span>

      <input
        ref="inputRef"
        v-model="draft"
        type="text"
        :disabled="disabled"
        :placeholder="domains.length === 0 ? (placeholder || t('ddnsMultiDomainPlaceholder')) : (morePlaceholder || t('ddnsMultiDomainMorePlaceholder'))"
        class="min-w-0 max-w-full flex-[1_1_14rem] bg-transparent py-0.5 font-mono text-xs text-foreground placeholder:font-sans placeholder:text-muted-foreground/75 focus:outline-none"
        :aria-label="label"
        :aria-invalid="Boolean(invalidHint)"
        @input="invalidHint = ''"
        @compositionstart="composing = true"
        @compositionend="composing = false"
        @keydown="handleKeydown"
        @blur="commitDraft"
        @paste="handlePaste"
      >
    </div>

    <div v-if="invalidHint" role="alert" class="flex items-center gap-1 text-xs font-medium wrap-anywhere text-rose-700 dark:text-rose-300">
      <Icon icon="tabler:alert-circle" width="13" height="13" />
      <span>{{ invalidHint }}</span>
    </div>
    <p class="text-xs leading-relaxed text-muted-foreground">
      {{ hint || t('ddnsMultiDomainHint') }}
    </p>
  </div>
</template>
