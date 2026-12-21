<script setup>
import { Icon } from '@iconify/vue'
import ControlIcon from './ui/ControlIcon.vue'
import { defineAsyncComponent, computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAdminSession } from '../composables/useAdminSession.js'
import { useTheme } from '../composables/useTheme.js'
import { getBackendStaticAssetUrl } from '../utils/config.js'
import { currentLang, t, toggleLanguage } from '../utils/i18n.js'
import { sources } from '../composables/useFleetConnection.js'
import FleetConnection from './FleetConnection.vue'
import PerformancePopover from './PerformancePopover.vue'
import ThemeOptionsModal from './ThemeOptionsModal.vue'

const AdminBreadcrumb = defineAsyncComponent(() => import('./admin/AdminBreadcrumb.vue'))
const props = defineProps({
  siteTitle: { type: String, default: 'CFSMX' },
  isLoggedIn: { type: Boolean, default: false },
  wsStatus: { type: String, default: 'disconnected' },
  showAdminChrome: { type: Boolean, default: false }
})

const router = useRouter()
const route = useRoute()
const { themeMode, cycleThemeMode } = useTheme()
const {
  mobileSidebarOpen,
  visitorPreviewMode,
  activeAdminTab,
  toggleVisitorPreview,
  navigateAdmin,
  openSettingsPalette
} = useAdminSession()

const menuOpen = ref(false)
const showThemeOptions = ref(false)

const handleMenuEscape = (e) => {
  if (menuOpen.value && e.key === 'Escape') {
    menuOpen.value = false
  }
}

const handleHeaderResize = () => {
  if (menuOpen.value && window.matchMedia('(min-width: 768px)').matches) {
    menuOpen.value = false
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleMenuEscape)
    window.addEventListener('resize', handleHeaderResize)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleMenuEscape)
    window.removeEventListener('resize', handleHeaderResize)
  }
})
const faviconSrc = computed(() => getBackendStaticAssetUrl('favicon.ico', 0))

const themeTitle = computed(() => {
  if (themeMode.value === 'light') return t('themeLight')
  if (themeMode.value === 'dark') return t('themeDark')
  return t('themeAuto')
})

const wsBadge = computed(() => {
  if (props.wsStatus === 'shield') return { label: t('shieldStatic'), cls: 'bg-emerald-500' }
  if (props.wsStatus === 'connected') return { label: t('wsConnected'), cls: 'bg-emerald-500' }
  if (props.wsStatus === 'paused') return { label: t('wsPausedHidden'), cls: 'bg-slate-400' }
  if (props.wsStatus === 'reconnecting') return { label: t('wsReconnecting'), cls: 'bg-amber-500' }
  return { label: t('wsDisconnected'), cls: 'bg-rose-500' }
})

const isAdminLoginRoute = computed(() => route.path === '/admin' && !props.isLoggedIn)
// Only show live WS badge on routes that maintain an active telemetry socket
// (hide on /admin login gate and static admin tabs like Settings, API/MCP, DB, Theme Store)
const isStaticAdminTab = computed(() =>
  props.showAdminChrome && route.path === '/admin' && activeAdminTab.value !== 'servers'
)
const showWsBadge = computed(() => !isAdminLoginRoute.value && !isStaticAdminTab.value && !(props.showAdminChrome && route.name === 'server-detail'))
const handleLogoClick = () => {
  if (props.isLoggedIn) {
    navigateAdmin('servers')
  }
  router.push(props.showAdminChrome ? '/admin' : '/')
}

const handleOpenAdmin = () => {
  if (props.isLoggedIn && visitorPreviewMode.value) {
    visitorPreviewMode.value = false
  }
  if (route.path !== '/admin') {
    router.push('/admin')
  }
}
</script>

<template>
  <header data-app-header class="emerald-header-blur sticky top-0 z-40 border-b border-border/60 bg-background/95 md:bg-background/85">
    <div class="cf-header-inner mx-auto flex h-14 max-w-[1360px] items-center justify-between gap-1 px-3 md:gap-3 md:px-4">
      <div class="flex min-w-0 items-center gap-2">
        <!-- Mobile Sidebar Trigger (logged-in Admin Mode only) -->
        <button
          v-if="showAdminChrome"
          type="button"
          class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:hidden"
          :aria-label="t('sidebarExpand')"
          @click="mobileSidebarOpen = true"
        >
          <ControlIcon name="menu" :size="18" />
        </button>

        <div class="flex min-w-0 items-center gap-2">
          <AdminBreadcrumb v-if="showAdminChrome" />
          <button v-else
            type="button"
            class="flex min-w-0 items-center gap-2 text-left"
            @click="handleLogoClick"
          >
            <img
              v-if="!showAdminChrome"
              :src="faviconSrc"
              :alt="siteTitle"
              class="size-7 shrink-0 rounded-md"
              @error="e => { e.target.style.display = 'none' }"
            >
            <span class="truncate text-base font-bold tracking-tight text-foreground">{{ siteTitle }}</span>
          </button>

          <FleetConnection v-if="showWsBadge && sources.length" />
          <span
            v-else-if="showWsBadge"
            class="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground sm:px-2"
            :title="wsBadge.label"
            :aria-label="wsBadge.label"
          >
            <span class="size-1.5 rounded-full" :class="wsBadge.cls" />
            <span class="hidden sm:inline">{{ wsBadge.label }}</span>
          </span>
        </div>
      </div>

      <button v-if="showAdminChrome" type="button" :aria-label="t('cmdkTriggerPlaceholder')"
        class="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-border bg-card px-3 text-xs text-muted-foreground hover:border-ring hover:text-foreground"
        @click="openSettingsPalette">
        <Icon icon="tabler:search" width="16" />
        <span class="hidden md:inline">{{ t('cmdkTriggerPlaceholder') }}</span>
        <kbd class="hidden rounded border border-border bg-muted px-1.5 py-0.5 font-mono md:inline">⌘K</kbd>
      </button>
      <template v-else>
      <button type="button" class="inline-flex shrink-0 items-center justify-center md:hidden" :aria-expanded="menuOpen"
        :aria-label="t('rowMore')" aria-controls="header-actions" @click="menuOpen = !menuOpen">
        <ControlIcon name="more" :size="20" />
      </button>
      <div v-if="menuOpen" class="absolute inset-x-0 top-full h-screen supports-[height:100dvh]:h-dvh md:hidden" @click="menuOpen = false" />
      <div id="header-actions" class="cf-header-actions shrink-0 items-center gap-1.5 whitespace-nowrap md:flex md:gap-1 lg:gap-1.5"
        :class="menuOpen ? 'flex' : 'hidden'" @keydown.esc="menuOpen = false">
        <!-- Visitor Preview / Exit Preview Toggle (logged-in admins only) -->
        <button
          v-if="isLoggedIn"
          type="button"
          class="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors"
          :class="visitorPreviewMode
            ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
            : 'border-border/70 bg-card text-muted-foreground hover:bg-muted hover:text-foreground'"
          :title="visitorPreviewMode ? t('exitVisitorPreview') : t('visitorPreview')"
          @click="menuOpen = false; toggleVisitorPreview()"
        >
          <Icon :icon="visitorPreviewMode ? 'tabler:layout-dashboard' : 'tabler:eye'" width="15" height="15" />
          <span class="hidden lg:inline">{{ visitorPreviewMode ? t('exitVisitorPreview') : t('visitorPreview') }}</span>
        </button>

        <!-- Local Browser Performance Switches -->
        <PerformancePopover />

        <!-- Server theme_options editor (desktop/tablet; mobile accesses via Settings -> Appearance to keep top bar uncluttered) -->
        <button
          v-if="isLoggedIn"
          type="button"
          class="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:inline-flex"
          :title="t('themeOptionsTitle')"
          @click="menuOpen = false; showThemeOptions = true"
        >
          <Icon icon="tabler:palette" width="16" height="16" />
          <span class="hidden xl:inline">{{ t('themeOptionsTitle') }}</span>
        </button>

        <!-- Language toggle -->
        <button
          type="button"
          class="inline-flex h-8 items-center justify-center rounded-lg px-2 text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          :title="t('langSwitch')"
          @click="toggleLanguage"
        >
          {{ currentLang === 'zh' ? 'EN' : '中' }}
        </button>

        <!-- Theme toggle -->
        <button
          type="button"
          class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          :title="themeTitle"
          :aria-label="themeTitle"
          @click="cycleThemeMode"
        >
          <ControlIcon :name="themeMode" :size="17" />
        </button>

        <!-- In-SPA Admin Login / Back to Monitor Toggle (shown when not logged in) -->
        <button
          v-if="!isLoggedIn && isAdminLoginRoute"
          type="button"
          class="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          :title="t('backHome')"
          @click="handleLogoClick"
        >
          <Icon icon="tabler:arrow-left" width="14" height="14" />
          <span class="hidden sm:inline">{{ t('backHome') }}</span>
        </button>
        <button
          v-else-if="!isLoggedIn"
          type="button"
          class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          :title="t('adminPanel')"
          :aria-label="t('adminPanel')"
          @click="menuOpen = false; handleOpenAdmin()"
        >
          <ControlIcon name="settings" :size="17" />
        </button>
      </div>
      </template>
    </div>

    <ThemeOptionsModal v-if="!showAdminChrome && isLoggedIn" v-model:open="showThemeOptions" />
  </header>
</template>
