<script setup>
import { nextTick, onBeforeUnmount, ref } from 'vue'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'
import { t } from '../../utils/i18n.js'

defineProps({ cancelLabel: String, confirmLabel: String, confirmDisabled: Boolean })
const dialog = ref(null)
const request = ref(null)
const typed = ref('')
let settle
useStackedModalLayer(request, () => finish(false))
function finish(answer) {
  dialog.value?.close()
  request.value = null
  settle?.(answer)
  settle = null
}
function confirm(title, target, impact, word = '', warning = '', options = {}) {
  if (request.value) return Promise.resolve(false)
  typed.value = ''
  const undoable = typeof options?.undoable === 'boolean' ? options.undoable : undefined
  request.value = { title, target, impact, word, warning, undoable }
  nextTick(() => dialog.value?.showModal())
  return new Promise(resolve => { settle = resolve })
}
onBeforeUnmount(() => finish(false))
defineExpose({ confirm, cancel: () => finish(false) })
</script>

<template>
  <dialog ref="dialog" class="fixed z-[55] m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-border bg-card text-foreground shadow-xl backdrop:bg-black/50"
    :aria-label="request?.title" @cancel.prevent="finish(false)">
    <div v-if="request" class="space-y-4 p-5 text-sm">
      <h2 class="font-semibold">{{ request.title }}</h2>
      <p class="rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-line wrap-anywhere">{{ request.target }}</p>
      <p class="whitespace-pre-line wrap-anywhere">{{ request.impact }}</p>
      <p
        v-if="request.undoable === false"
        data-confirm-immediate="true"
        class="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200"
      >
        {{ t('confirmImmediateNotice') }}
      </p>
      <p v-if="request.warning" role="alert" class="rounded-lg bg-rose-100 p-3 font-semibold whitespace-pre-line wrap-anywhere text-rose-900 dark:bg-rose-950 dark:text-rose-100">{{ request.warning }}</p>
      <slot />
      <label v-if="request.word" class="block">
        {{ t('confirmWord', { word: request.word }) }}
        <input v-model="typed" autocomplete="off" class="mt-1 block w-full rounded-lg border border-input bg-background p-2">
      </label>
      <div class="flex flex-wrap justify-end gap-2">
        <button type="button" autofocus class="rounded-lg border border-border px-4 py-2" @click="finish(false)">{{ cancelLabel || t('cancelBtn') }}</button>
        <button
          type="button"
          class="rounded-lg px-4 py-2 font-medium disabled:opacity-50"
          :class="request.undoable === false
            ? 'bg-emerald-700 text-white hover:bg-emerald-800 dark:bg-emerald-500 dark:text-slate-950'
            : 'bg-rose-700 text-white hover:bg-rose-800 dark:bg-rose-300 dark:text-slate-950'"
          :disabled="confirmDisabled || typed !== request.word"
          @click="finish(true)"
        >
          {{ confirmLabel || request.title }}
        </button>
      </div>
    </div>
  </dialog>
</template>
