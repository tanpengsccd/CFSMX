<script setup>
import { onScopeDispose, ref, watch } from 'vue'
import { startRegistration, WebAuthnAbortService } from '@simplewebauthn/browser'
import { http } from '../../utils/http.js'
import { passkeyErrorKey } from '../../utils/passkeyErrors.js'

import LockedControlGuard from './LockedControlGuard.vue'
import DangerConfirmModal from './DangerConfirmModal.vue'
import CollapsibleSection from './CollapsibleSection.vue'
import FieldHelpTip from './FieldHelpTip.vue'
import { t } from './i18n.js'

const confirmDialog = ref(null)
const props = defineProps({
  hasPassword: Boolean,
  trans: { type: Object, required: true },
  apiIndex: { type: Number, default: 0 },
  active: { type: Boolean, default: false },
  available: { type: Boolean, default: false }
})

const credentials = ref([])
const name = ref('')
const password = ref('')
const message = ref('')
const loading = ref(false)
const busy = ref(false)
let contextVersion = 0
let loadVersion = 0
let registrationActive = false

const isCurrent = (version) => version === contextVersion && props.active && props.available
const resetContext = () => {
  contextVersion++
  loadVersion++
  if (registrationActive) WebAuthnAbortService.cancelCeremony()
  registrationActive = false
  busy.value = false
  loading.value = false
  credentials.value = []
  name.value = ''
  password.value = ''
  message.value = ''
}

onScopeDispose(resetContext)

const request = (data, index = props.apiIndex) => http.postByIndex('/admin/api', data, index, { autoRedirect: false })
const formatDate = (value) => {
  const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString()
}

const load = async () => {
  if (!props.active || !props.available) return
  loading.value = true
  const context = contextVersion
  const version = ++loadVersion
  const index = props.apiIndex
  try {
    const result = await request({ action: 'passkey_list' }, index)
    if (!isCurrent(context) || version !== loadVersion) return
    if (result.error) throw new Error(result.error)
    credentials.value = Array.isArray(result.data?.credentials) ? result.data.credentials : []
  } catch (_) {
    if (isCurrent(context) && version === loadVersion) message.value = props.trans.passkeyFailed
  } finally {
    if (isCurrent(context) && version === loadVersion) loading.value = false
  }
}

watch(() => [props.active, props.available, props.apiIndex], () => {
  resetContext()
  load()
}, { immediate: true, flush: 'sync' })

const add = async () => {
  if (busy.value || !password.value || !props.available) return
  busy.value = true
  message.value = ''
  const index = props.apiIndex
  const context = contextVersion
  const credentialName = name.value
  let stage = 'options'
  try {
    const result = await request({ action: 'passkey_register_options', password: password.value }, index)
    if (!isCurrent(context)) return
    password.value = ''
    if (result.error || !result.data?.options || !result.data?.challengeId) throw new Error(result.error || 'options')
    stage = 'device'
    registrationActive = true
    const credential = await startRegistration({ optionsJSON: result.data.options })
    if (!isCurrent(context)) return
    registrationActive = false
    stage = 'verify'
    const verified = await request({ action: 'passkey_register_verify', challengeId: result.data.challengeId, credential, name: credentialName }, index)
    if (!isCurrent(context)) return
    if (verified.error) throw new Error(verified.error)
    name.value = ''
    await load()
    if (isCurrent(context)) message.value = props.trans.passkeyAdded
  } catch (error) {
    if (isCurrent(context)) message.value = props.trans[passkeyErrorKey(error, stage)] || props.trans.passkeyFailed
  } finally {
    if (isCurrent(context)) {
      registrationActive = false
      password.value = ''
      busy.value = false
    }
  }
}

const remove = async (key) => {
  if (busy.value) return
  if (!password.value) {
    message.value = props.trans.passkeyPasswordRequired
    return
  }
  const index = props.apiIndex
  const context = contextVersion
  if (!props.hasPassword && credentials.value.length < 2) return
  if (!await confirmDialog.value.confirm(t('removeKey'), key.name || key.id, t('removeKeyImpact'), 'DELETE')) return
  if (!isCurrent(context) || busy.value) return
  busy.value = true
  message.value = ''
  try {
    const result = await request({ action: 'passkey_delete', id: key.id, password: password.value }, index)
    if (!isCurrent(context)) return
    if (result.error) throw new Error(result.error)
    await load()
    if (isCurrent(context)) message.value = props.trans.passkeyDeleted
  } catch (_) {
    if (isCurrent(context)) message.value = props.trans.passkeyFailed
  } finally {
    if (isCurrent(context)) {
      password.value = ''
      busy.value = false
    }
  }
}
</script>

<template>
  <CollapsibleSection id="sec_passkey" icon="tabler:fingerprint" :title="t('secPasskeyTitle')"
    :subtitle="available ? t('passkeyReady') : t('passkeyUnsupported')"
    :badge="loading ? '—' : credentials.length ? t('keyCount', { n: credentials.length }) : t('noKeys')" :tone="credentials.length ? 'on' : 'neutral'">
    <span>{{ t('secPasskeyAddBtn') }}<FieldHelpTip :text="t('helpPasskey')" /></span>
    <LockedControlGuard :locked="!available" :reason="t('passkeyUnsupported')">
      <div class="mt-1 flex flex-wrap items-center gap-2">
        <input v-model.trim="name" :aria-label="t('secPasskeyNamePlaceholder')" :placeholder="t('secPasskeyNamePlaceholder')" class="setting-input !mt-0 flex-1 basis-52">
        <input v-model="password" type="password" autocomplete="current-password" :disabled="busy" :aria-label="trans.passkeyPassword" :placeholder="trans.passkeyPassword" class="setting-input !mt-0 flex-1 basis-52">
        <LockedControlGuard :locked="!password" :reason="trans.passkeyPasswordHint">
          <button type="button" :disabled="busy" class="action" @click="add">{{ t('secPasskeyAddBtn') }}</button>
        </LockedControlGuard>
      </div>
    </LockedControlGuard>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="!loading && !credentials.length" class="text-muted-foreground">{{ t('secPasskeyEmpty') }}</p>
    <ul v-else class="divide-y divide-border">
      <li v-for="pk in credentials" :key="pk.id" class="flex items-center justify-between gap-3 py-2">
        <div class="min-w-0 wrap-anywhere">{{ pk.name || pk.id }}
          <p class="text-muted-foreground">{{ pk.created_at ? formatDate(pk.created_at) : '' }}</p>
        </div>
        <LockedControlGuard class="shrink-0" :block="false" :locked="!hasPassword && credentials.length < 2" :reason="t('lastKeyLock')">
          <button type="button" class="action text-rose-700 dark:text-rose-300" :disabled="busy" @click="remove(pk)">{{ t('deleteBtn') }}</button>
        </LockedControlGuard>
      </li>
    </ul>
  </CollapsibleSection>
  <DangerConfirmModal ref="confirmDialog" />
</template>
