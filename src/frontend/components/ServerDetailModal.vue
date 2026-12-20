<script setup>
import { Icon } from '@iconify/vue'
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { isServerOnline } from '../utils/api.js'
import { buildAdminEntryUrl } from '../utils/config.js'
import { t } from '../utils/i18n.js'
import { openUrlInNewTab, shouldOpenEditInNewTab } from '../utils/viewport.js'
import ServerDetailContent from './ServerDetailContent.vue'
import ModalDialog from './ui/ModalDialog.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  server: { type: Object, default: null },
  sysConfig: { type: Object, default: () => ({}) },
  isLoggedIn: { type: Boolean, default: false },
  adminMode: { type: Boolean, default: false },
  ddnsBusy: { type: Boolean, default: false },
  ddnsLock: String,
  globalDdnsEnabled: { type: Boolean, default: false },
  editLoading: { type: Boolean, default: false }
})

const emit = defineEmits([
  'update:open',
  'edit-node',
  'copy-cmd',
  'toggle-ddns',
  'edit-ddns',
  'sync-ddns',
  'delete-server',
  'go-cloudflare-settings'
])
const router = useRouter()

const online = computed(() => props.server?._metrics?.online ?? isServerOnline(props.server))
const showAdminActions = computed(() => Boolean(props.adminMode && props.server?._adminHydrated))
const ddnsStatusDotClass = computed(() => {
  const ddns = props.server?.ddns
  if (!ddns?.domain) return 'bg-slate-400/75'
  if (ddns.last_error) return 'bg-rose-500'
  if (ddns.ip_drifted) return 'bg-amber-500'
  if (ddns.enabled) return 'bg-emerald-500'
  return 'bg-slate-400/75'
})
const editUrl = computed(() =>
  props.server && props.adminMode
    ? buildAdminEntryUrl({ editServerId: props.server.id, apiIndex: props.server.apiIndex || 0 })
    : ''
)

const handleEditClick = () => {
  if (!props.server || !props.adminMode || props.editLoading) return
  if (shouldOpenEditInNewTab()) {
    openUrlInNewTab(editUrl.value)
    return
  }
  emit('edit-node', props.server)
}

const openFullDetailPage = () => {
  if (!props.server) return
  emit('update:open', false)
  router.push({
    name: 'server-detail',
    params: { id: props.server.id },
    query: props.server.apiIndex ? { apiIndex: String(props.server.apiIndex) } : undefined
  })
}
</script>

<template>
  <ModalDialog
    :open="open && Boolean(server)"
    :title="server?.name || ''"
    max-width-class="max-w-5xl"
    @update:open="emit('update:open', $event)"
  >
    <template #header-prefix>
      <span
        class="inline-block size-2.5 shrink-0 rounded-full"
        :class="server?._metrics?.state === 'unreported' ? 'bg-slate-500' : online ? 'bg-emerald-500' : 'bg-rose-500'"
      />
    </template>

    <template #header-actions>
      <button
        v-if="showAdminActions"
        type="button"
        :title="t('copyCmdTitle')"
        :aria-label="t('copyCmdTitle')"
        class="inline-flex min-h-8 min-w-8 items-center justify-center gap-1 rounded-md border border-border/70 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        @click="emit('copy-cmd', server)"
      >
        <Icon icon="tabler:terminal-2" width="14" height="14" />
        <span class="hidden sm:inline">{{ t('copyCmdShort') }}</span>
      </button>
      <button
        v-if="showAdminActions"
        type="button"
        :title="t('ddnsQuickTitle')"
        :aria-label="t('ddnsQuickTitle')"
        class="inline-flex min-h-8 min-w-8 items-center justify-center gap-1 rounded-md border border-border/70 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-600 dark:hover:text-emerald-400"
        @click="emit('edit-ddns', server)"
      >
        <Icon icon="tabler:world-cog" width="14" height="14" />
        <span class="size-1.5 shrink-0 rounded-full" :class="ddnsStatusDotClass" />
        <span class="hidden sm:inline">DDNS</span>
      </button>
      <button
        v-if="editUrl"
        type="button"
        :disabled="editLoading"
        :title="t('editNodeTip')"
        :aria-label="t('editNode')"
        class="inline-flex min-h-8 min-w-8 items-center justify-center gap-1 rounded-md border border-border/70 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-600 disabled:cursor-wait disabled:opacity-60 dark:hover:text-emerald-400"
        @click="handleEditClick"
      >
        <Icon :icon="editLoading ? 'tabler:loader-2' : 'tabler:edit'" :class="editLoading ? 'animate-spin' : ''" width="14" height="14" />
        <span :class="showAdminActions ? 'hidden sm:inline' : ''">{{ t('editNode') }}</span>
      </button>
      <button
        type="button"
        :title="t('openFullPage')"
        :aria-label="t('openFullPage')"
        class="inline-flex min-h-8 min-w-8 items-center justify-center gap-1 rounded-md border border-border/70 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        @click="openFullDetailPage"
      >
        <Icon icon="tabler:external-link" width="14" height="14" />
        <span class="hidden sm:inline">{{ t('openFullPage') }}</span>
      </button>
    </template>

    <ServerDetailContent
      v-if="server"
      :server="server"
      :sys-config="sysConfig"
      :is-logged-in="isLoggedIn"
      :admin-mode="adminMode"
      :ddns-busy="ddnsBusy"
      :global-ddns-enabled="globalDdnsEnabled" :ddns-lock="ddnsLock"
      @edit-server="handleEditClick"
      @copy-cmd="emit('copy-cmd', $event)"
      @toggle-ddns="emit('toggle-ddns', $event)"
      @edit-ddns="emit('edit-ddns', $event)"
      @sync-ddns="emit('sync-ddns', $event)"
      @delete-server="emit('delete-server', $event)"
      @go-cloudflare-settings="emit('go-cloudflare-settings')"
    />
  </ModalDialog>
</template>
