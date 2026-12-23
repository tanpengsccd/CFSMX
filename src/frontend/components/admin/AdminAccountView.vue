<script setup>
import Switch from './Switch.vue'
import { computed } from 'vue'
import { canUsePasskeys } from '../../utils/passkeyLogin.js'
import { getApiBaseByIndex } from '../../utils/config.js'
import { currentLang, en, t, zh } from './i18n.js'
import PasskeyManager from './PasskeyManager.vue'
import CollapsibleSection from './CollapsibleSection.vue'

import LockedControlGuard from './LockedControlGuard.vue'

defineEmits(['clear-legacy', 'sign-out-all'])
const props = defineProps({ dirty: Boolean, hasLegacyPassword: Boolean, form: Object, apiIndex: Number })
const changePassword = defineModel('changePassword', { type: Boolean })
function togglePassword() {
  changePassword.value = !changePassword.value
  if (!changePassword.value) {
    props.form.password = ''
    props.form.confirm_password = ''
  }
}
const strength = computed(() => {
  const value = props.form.password
  const groups = [/[A-Z]/, /[a-z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter(re => re.test(value)).length
  return t(value.length < 10 || groups < 2 ? 'passwordWeak' : value.length >= 14 && groups >= 3 ? 'passwordStrong' : 'passwordFair')
})
const passkeySupported = computed(() => canUsePasskeys(getApiBaseByIndex(props.apiIndex)))
</script>

<template>
  <h1 class="text-xl font-bold tracking-tight">{{ t('navAccount') }}</h1>
  <CollapsibleSection id="sec_credentials" default-open icon="tabler:user-shield" :title="t('secAdminUserTitle')" :subtitle="t('loginSub')"
    :badge="form.password_configured ? t('passwordReady') : t('passwordNeeded')" :tone="form.password_configured ? 'neutral' : 'warning'">
    <div>
      <label for="username">{{ t('adminUsername') }}</label>
      <input id="username" data-setting-id="username" v-model.trim="form.username" class="setting-input" autocomplete="username">
      <p class="hint">{{ t('helpUsername') }}</p>
    </div>
    <div>
      <button type="button" class="action" :aria-expanded="changePassword" @click="togglePassword">
        {{ changePassword ? t('cancelBtn') : t('secChangePasswordBtn') }}
      </button>
      <span class="hint">{{ t('helpPassword') }}</span>
    </div>
    <div class="cf-collapse-grid" :data-open="changePassword" :inert="!changePassword" data-setting-id="password" @reveal-setting="changePassword = true">
      <div class="cf-collapse-inner"><div class="space-y-3">
      <label class="block">{{ t('secNewPassword') }}
        <input v-model="form.password" type="password" class="setting-input" autocomplete="new-password">
      </label>
      <p class="text-muted-foreground" aria-live="polite">{{ form.password ? strength : t('helpPassword') }}</p>
      <label class="block">{{ t('secConfirmPassword') }}
        <input v-model="form.confirm_password" type="password" class="setting-input" autocomplete="new-password">
      </label>
      <p v-if="form.confirm_password && form.password !== form.confirm_password" role="alert" class="text-rose-700 dark:text-rose-300">{{ t('passwordMismatch') }}</p>
      </div></div>
    </div>
  </CollapsibleSection>

  <PasskeyManager active :available="passkeySupported" :trans="currentLang === 'zh' ? zh : en"
    :has-password="form.password_configured" :api-index="apiIndex" />

  <CollapsibleSection id="sec_advanced" icon="tabler:lock" :title="t('secAdvancedTitle')" :subtitle="t('accessSub')"
    :badge="form.is_public ? t('publicPanel') : t('privatePanel')">
    <div>
      <p v-if="!form.is_public" class="notice">{{ t('privateScope') }}</p>
      <label class="inline-flex items-center gap-2"><Switch v-model="form.is_public" />{{ t('settingsPublicAccess') }}</label>
      <span class="hint">{{ t('helpPublic') }}</span>
      <p class="notice">{{ t('privateRisk') }}</p>
    </div>
    <div v-if="hasLegacyPassword" data-setting-id="app_password" class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-500/10 p-3 text-amber-900 dark:text-amber-200">
      {{ t('oldPassword') }}
      <button type="button" class="action" @click="$emit('clear-legacy')">{{ t('clearOld') }}</button>
    </div>
    <div data-setting-id="jwt_secret" class="space-y-2">
      <p class="text-muted-foreground">{{ t('helpJWT') }}</p>
      <LockedControlGuard :locked="dirty || !form.password_configured" :reason="t(dirty ? 'need_save' : 'passwordNeeded')">
        <button type="button" class="action text-rose-800 dark:text-rose-200" @click="$emit('sign-out-all')">{{ t('forceLogout') }}</button>
      </LockedControlGuard>
    </div>
  </CollapsibleSection>
</template>
