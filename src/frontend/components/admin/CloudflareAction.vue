<script setup>
import { Icon } from '@iconify/vue'
import { computed, ref, watch } from 'vue'
import DangerConfirmModal from './DangerConfirmModal.vue'
import { adminPost } from '../../utils/adminApi.js'
import { currentLang, t } from './i18n.js'
import { jumpToSetting } from './settingFocus.js'
const props = defineProps({
  side: String,
  hosts: String,
  dirty: Boolean,
  apiIndex: Number,
  managed: Boolean,
  enabled: Boolean
})
const emit = defineEmits(['reload'])
const zh = computed(() => currentLang.value === 'zh')
const busy = ref(false),
  modal = ref(),
  result = ref()
watch([() => props.dirty, () => props.hosts], () => (result.value = null))
const link = computed(() =>
  [result.value?.signupUrl, result.value?.dashboardUrl].find((url) =>
    /^https:\/\/(dash|one\.dash)\.cloudflare\.com\//.test(url)
  )
)
async function run(action, dryRun = false) {
  if (busy.value) return
  if (props.dirty) {
    result.value = { message: t('need_save') }
    return
  }
  const hosts = props.hosts?.split(',').filter(Boolean)
  if (props.side && !hosts?.length) {
    result.value = { message: t('invalidHost') }
    return
  }
  if (
    !dryRun &&
    !(await modal.value.confirm(
      t(action),
      hosts?.join('\n') || 'Cloudflare Access',
      zh.value ? '将修改云端配置，可能影响登录或流量。' : 'Cloud changes may affect sign-in or traffic.',
      action === 'cf_access_remove' ? 'DELETE' : '',
      '',
      action === 'cf_access_remove' ? {} : { undoable: false }
    ))
  )
    return
  if (props.dirty) return
  busy.value = true
  try {
    const res = await adminPost(
      { action, dryRun, ...(props.side ? { side: props.side, hosts } : {}) },
      props.apiIndex,
      { timeoutMs: 60000 }
    )
    result.value = res.data || res.cloudflareResult || { error: res.error, message: res.message }
    if (!props.side && !dryRun && result.value.success) emit('reload', result.value)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="space-y-2">
    <DangerConfirmModal ref="modal" />
    <div class="flex flex-wrap gap-2" :inert="busy">
      <button type="button" v-if="side" class="action" @click="run('cf_worker_domain_bind')">
        {{ zh ? '应用到 Worker' : 'Bind to Worker' }}
      </button>
      <template v-else>
        <button type="button" v-if="enabled" class="action" @click="run('cf_access_sync', true)">
          {{ zh ? '预检' : 'Preflight' }}
        </button>
        <button type="button" v-if="enabled" class="action" @click="run('cf_access_sync')">
          {{ zh ? '同步 Access 应用' : 'Sync Access' }}
        </button>
        <button type="button" v-if="managed" class="action" @click="run('cf_access_remove')">
          {{ zh ? '移除托管 Access' : 'Remove managed Access' }}
        </button>
      </template>
    </div>
    <p v-if="busy">{{ t('loading') }}</p>
    <div v-if="result" role="status" :class="result.success ? 'signal' : 'notice'">
      <Icon v-if="result.success" aria-hidden="true" icon="tabler:check" width="13" class="inline shrink-0 align-[-2px]" /> {{ result.message || result.error }}
      {{ result.missingPermissions?.join(', ') }} {{ result.service || result.teamDomain }}
      {{ result.emailCount }}
      <pre v-if="result.destinations" class="whitespace-pre-wrap">{{ result.destinations }}</pre>
      <p v-for="row in result.results" :key="row.host">
        {{ row.host }} · {{ row.status || row.error }} {{ row.missingPermissions?.join(', ') }}
      </p>
      <button type="button" v-if="!result.success" class="action" @click="jumpToSetting('cf_wizard')">
        {{ zh ? '一键补权' : 'Upgrade token' }}
      </button>
      <a v-if="link" :href="link" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 underline">Cloudflare <Icon aria-hidden="true" icon="tabler:external-link" width="13" class="shrink-0" /></a>
    </div>
  </div>
</template>
