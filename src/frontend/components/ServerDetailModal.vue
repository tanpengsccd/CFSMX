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
