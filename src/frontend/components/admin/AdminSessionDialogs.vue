<script setup>
import { nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { registerLeavePrompt, useAdminSession } from '../../composables/useAdminSession.js'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'
import { needsAdminPassword, registerPasswordPrompt } from '../../utils/adminApi.js'
import { getApiBaseByIndex } from '../../utils/config.js'
import DangerConfirmModal from './DangerConfirmModal.vue'
import { t } from './i18n.js'

const { selectedApiIndex } = useAdminSession()
const host = index => new URL(getApiBaseByIndex(index) || location.origin, location.origin).host
const leave = ref(null)
const unregisterLeave = registerLeavePrompt(() =>
  leave.value?.confirm(t('leaveTitle'), host(selectedApiIndex.value), t('leaveHint'))
)

const dialog = ref(null)
const password = ref(null)
const pending = shallowRef(null)
const busy = ref(false)
const wrong = ref(false)
const queue = []
const unregisterPassword = registerPasswordPrompt((index, send) => new Promise(resolve => {
  queue.push({ host: host(index), send, resolve })
  openNext()
}))

function openNext() {
  if (pending.value || !queue.length) return
  pending.value = queue.shift()
  wrong.value = false
  nextTick(() => dialog.value?.showModal())
}
function finish(result) {
  if (password.value) password.value.value = ''
  dialog.value?.close()
  pending.value?.resolve(result)
  pending.value = null
  openNext()
}
const cancelled = () => ({ error: t('verifyCanceled'), cancelled: true })
function cancel() {
  if (!busy.value) finish(cancelled())
}
useStackedModalLayer(pending, cancel)
async function verify() {
  if (!pending.value || busy.value || !password.value.value) return
  busy.value = true
  let result
  try {
    const request = pending.value.send(password.value.value)
    password.value.value = ''
    result = await request
  } catch {
    return finish({ error: t('loadError') })
  } finally {
    busy.value = false
  }
  if (!needsAdminPassword(result)) return finish(result)
  wrong.value = true
  await nextTick()
  password.value?.focus()
}
onBeforeUnmount(() => {
  unregisterPassword()
  unregisterLeave()
  for (const item of queue.splice(0)) item.resolve(cancelled())
  finish(cancelled())
})
</script>

<template>
  <DangerConfirmModal ref="leave" :cancel-label="t('keepEditing')" :confirm-label="t('leaveDiscard')" />
  <dialog ref="dialog" :aria-label="t('verifyTitle')" @cancel.prevent="cancel"
    class="fixed m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-border bg-card text-foreground shadow-xl backdrop:bg-black/50">
    <form v-if="pending" class="space-y-4 p-5 text-sm" autocomplete="off" @submit.prevent="verify">
      <h2 class="font-semibold">{{ t('verifyTitle') }}</h2>
      <p class="rounded-lg bg-muted p-3 text-xs wrap-anywhere">{{ pending.host }}</p>
      <label class="block">
        {{ t('adminPassword') }}
        <input ref="password" autofocus required type="password" autocomplete="off" :disabled="busy" :aria-invalid="wrong"
          class="mt-1 block w-full rounded-lg border border-input bg-background p-2 text-base focus-visible:ring-2 focus-visible:ring-ring">
        <span class="mt-1 block text-xs leading-relaxed text-muted-foreground">{{ t('verifyHint') }}</span>
      </label>
      <p v-if="wrong" role="alert" class="rounded-lg bg-rose-50 p-3 text-rose-900 dark:bg-rose-950 dark:text-rose-100">{{ t('verifyRetry') }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <button type="button" class="rounded-lg border border-border px-4 py-2" :disabled="busy" @click="cancel">{{ t('cancelBtn') }}</button>
        <button type="submit" class="rounded-lg bg-emerald-700 px-4 py-2 font-medium text-white disabled:opacity-50 dark:bg-emerald-400 dark:text-slate-950"
          :disabled="busy">{{ t(busy ? 'loading' : 'verifySubmit') }}</button>
      </div>
    </form>
  </dialog>
</template>
