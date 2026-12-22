<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import { isSecretMaskSentinel } from '../../../shared/secretMask.js'
import { t } from './i18n.js'

const props = defineProps({ writeOnly: Boolean, id: String, saved: String, multiline: Boolean, placeholder: String, maxlength: Number })
const value = defineModel({ type: String, default: '' })
const input = ref(null)
const editing = ref(false)
const visible = ref(false)
const stored = computed(() => isSecretMaskSentinel(value.value))
const canCancel = computed(() => isSecretMaskSentinel(props.saved) && (editing.value || value.value !== props.saved))
watch([stored, () => props.saved], () => {
  if (stored.value) editing.value = visible.value = false
})
function replace() {
  editing.value = true
  nextTick(() => input.value?.focus())
}
function cancel() {
  editing.value = visible.value = false
  value.value = props.saved
}
// 密码框会吞掉换行，多行请求头按原文接收。
function paste(event) {
  if (!props.multiline || visible.value) return
  const text = event.clipboardData?.getData('text/plain')
  if (!text || !/[\r\n]/.test(text)) return
  event.preventDefault()
  const { value: raw, selectionStart, selectionEnd } = event.target
  value.value = (raw.slice(0, selectionStart) + text + raw.slice(selectionEnd)).slice(0, props.maxlength)
}
</script>

<template>
  <div class="flex min-w-0 items-start gap-2">
    <div class="relative min-w-0 flex-1">
      <input v-if="stored && !editing" :id="id" readonly class="setting-input !mt-0" :value="value">
      <textarea v-else-if="multiline && visible" :id="id" v-model="value" class="setting-input !mt-0 !h-auto py-2 !pr-12"
        rows="3" :maxlength="maxlength" :placeholder="placeholder" />
      <input v-else ref="input" :id="id" class="setting-input !mt-0 !pr-12" :type="visible ? 'text' : 'password'"
        :value="stored || multiline && /[\r\n]/.test(value) ? '' : value" autocomplete="new-password"
        :maxlength="maxlength" :placeholder="multiline && value && !stored ? t('replaceToken') : placeholder"
        @input="value = $event.target.value" @paste="paste">
      <button v-if="!stored && value && !writeOnly" type="button" class="absolute inset-y-0 right-0 grid size-9 place-items-center text-muted-foreground"
        :aria-label="t('showSecret')" :aria-pressed="visible" @click="visible = !visible">
        <Icon :icon="visible ? 'tabler:eye-off' : 'tabler:eye'" width="16" />
      </button>
    </div>
    <button v-if="stored && !editing" type="button" class="action" @click="replace">{{ t('replaceSecret') }}</button>
    <button v-else-if="canCancel" type="button" class="action" @click="cancel">{{ t('cancelBtn') }}</button>
  </div>
</template>
