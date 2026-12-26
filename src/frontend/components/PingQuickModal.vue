<script setup>
import { Icon } from '@iconify/vue'
import { t } from '../utils/i18n.js'
import ServerDetailContent from './ServerDetailContent.vue'
import ModalDialog from './ui/ModalDialog.vue'

defineProps({
  open: { type: Boolean, default: false },
  server: { type: Object, default: null },
  sysConfig: { type: Object, default: () => ({}) },
  isLoggedIn: { type: Boolean, default: false },
  adminMode: { type: Boolean, default: false }
})

const emit = defineEmits(['update:open'])
</script>

<template>
  <ModalDialog
    :open="open && Boolean(server)"
    :title="server ? `${server.name} · ${t('specPing')}` : ''"
    max-width-class="max-w-5xl"
    @update:open="emit('update:open', $event)"
  >
    <template #header-prefix>
      <Icon icon="tabler:radar-2" width="18" height="18" class="text-emerald-500" />
    </template>

    <ServerDetailContent
      v-if="server"
      :server="server"
      :sys-config="sysConfig"
      :is-logged-in="isLoggedIn"
      :admin-mode="adminMode"
      ping-only
    />
  </ModalDialog>
</template>
