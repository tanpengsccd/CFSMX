<script setup>
import { useRoute } from 'vue-router'
import { useAdminSession } from '../../composables/useAdminSession.js'
import { t } from '../../utils/i18n.js'
import { adminTabs, settingsSections } from './navigation.js'

const route = useRoute()
const { activeAdminTab, activeSettingsSection, activeDetailBreadcrumbName, navigateAdmin } = useAdminSession()
</script>

<template>
  <nav aria-label="Breadcrumb" class="flex min-w-0 items-center gap-2 text-sm font-semibold">
    <template v-if="route.name === 'server-detail'">
      <router-link to="/" class="hidden items-center text-muted-foreground hover:text-foreground sm:inline-flex">{{ t('navServers') }}</router-link>
      <span class="hidden text-muted-foreground sm:block">/</span>
      <router-link :to="route.fullPath" class="inline-flex min-w-0 items-center" aria-current="page"><span class="truncate">{{ activeDetailBreadcrumbName || t('rowDetail') }}</span></router-link>
    </template>
    <template v-else-if="route.path === '/admin' && activeAdminTab === 'settings'">
      <button type="button" class="hidden shrink-0 items-center text-muted-foreground hover:text-foreground sm:inline-flex"
        @click="navigateAdmin('settings', 'display')">{{ t('navSettings') }}</button>
      <span class="hidden text-muted-foreground sm:block">/</span>
      <router-link :to="route.fullPath" class="inline-flex min-w-0 items-center" aria-current="page"><span class="truncate">{{ t(settingsSections[activeSettingsSection]) }}</span></router-link>
    </template>
    <router-link v-else :to="route.fullPath" class="inline-flex min-w-0 items-center" aria-current="page"><span class="truncate">{{ t(route.path === '/admin' ? adminTabs[activeAdminTab] : 'navServers') }}</span></router-link>
  </nav>
</template>
