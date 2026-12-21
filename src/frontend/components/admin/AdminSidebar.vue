<script setup>
import { Icon } from '@iconify/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAdminSession } from '../../composables/useAdminSession.js'
import { useTheme } from '../../composables/useTheme.js'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'
import { getApiBases, hasMultipleApiBases } from '../../utils/config.js'
import { currentLang, t, toggleLanguage } from '../../utils/i18n.js'
import { adminTabs, settingsSections } from './navigation.js'
import ControlIcon from '../ui/ControlIcon.vue'
import PerformancePopover from '../PerformancePopover.vue'
import ThemeOptionsModal from '../ThemeOptionsModal.vue'
import FieldHelpTip from './FieldHelpTip.vue'

defineProps({ siteTitle: { type: String, default: 'CFSMX' } })
const emit = defineEmits(['logout'])
const router = useRouter()
const route = useRoute()
const {
  settingsPaletteOpen, sidebarExpanded, mobileSidebarOpen, activeAdminTab, activeSettingsSection, settingsGroupExpanded,
  selectedApiIndex, adminFleetCounts, toggleSidebarExpanded, navigateAdmin, toggleVisitorPreview
} = useAdminSession()
const { themeMode, cycleThemeMode } = useTheme()
const themeTitle = computed(() => t({ light: 'themeLight', dark: 'themeDark', auto: 'themeAuto' }[themeMode.value]))
const showThemeOptions = ref(false)
const icons = {
  servers: 'tabler:server-2', settings: 'tabler:settings', account: 'tabler:user-shield',
  apiMcp: 'tabler:plug-connected', database: 'tabler:database', themeStore: 'tabler:palette'
}
const active = computed(() => route.path === '/admin' ? activeAdminTab.value : route.path === '/' ? 'servers' : '')
const expanded = computed(() => sidebarExpanded.value || mobileSidebarOpen.value)
const flyout = ref(false)
const menu = ref(null)
const sidebar = ref(null)
const top = ref(0)
let timer
let previous
const trigger = () => sidebar.value?.querySelector('[data-tab="settings"]')
function hideMenu() {
  clearTimeout(timer)
  flyout.value = false
}
function keepMenu() { clearTimeout(timer) }
function scheduleHide() {
  if (menu.value?.contains(document.activeElement)) return
  clearTimeout(timer)
  timer = setTimeout(hideMenu, 200)
}
function openMenu(focus = false) {
  clearTimeout(timer)
  if (expanded.value) return
  top.value = Math.max(8, Math.min(trigger().getBoundingClientRect().top, window.innerHeight - 248))
  flyout.value = true
  if (focus) nextTick(() => menu.value?.querySelector('button')?.focus())
}
function move(event) {
  if (!flyout.value || !menu.value) return
  if (event.key === 'Escape') {
    hideMenu()
    trigger()?.focus()
  } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault()
    const buttons = [...menu.value.querySelectorAll('button')]
    const i = buttons.indexOf(document.activeElement)
    buttons[(i + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus()
  }
}
function outside(event) {
  if (!menu.value?.contains(event.target) && !trigger()?.contains(event.target)) hideMenu()
}
function go(tab, section) {
  hideMenu()
  if (tab === 'settings' && !section) {
    if (!expanded.value) return openMenu(true)
    settingsGroupExpanded.value = !settingsGroupExpanded.value
    return
  }
  navigateAdmin(tab, section)
  if (route.path !== '/admin' && !(tab === 'servers' && route.path === '/')) {
    router.push({ path: '/admin', query: { tab, section, apiIndex: selectedApiIndex.value || undefined } })
  }
}
const closeDrawer = () => { mobileSidebarOpen.value = false }
useStackedModalLayer(mobileSidebarOpen, closeDrawer, {
  canClose: () => !document.querySelector('.cf-popover')
})
watch(mobileSidebarOpen, async open => {
  if (open) previous = document.activeElement
  await nextTick()
  if (open) sidebar.value?.querySelector('[data-close]')?.focus()
  else previous?.focus()
})
watch([expanded, settingsPaletteOpen], hideMenu)
function resize() {
  hideMenu()
  if (window.matchMedia('(min-width: 768px)').matches) closeDrawer()
}
onMounted(() => {
  window.addEventListener('resize', resize)
  document.addEventListener('pointerdown', outside)
  document.addEventListener('focusin', outside)
  document.addEventListener('keydown', move)
})
onBeforeUnmount(() => {
  hideMenu()
  closeDrawer()
  window.removeEventListener('resize', resize)
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('focusin', outside)
  document.removeEventListener('keydown', move)
})
const utilities = computed(() => [
  ['preview', 'tabler:eye', t('visitorPreview'), toggleVisitorPreview],
  ['options', 'tabler:adjustments', t('adminThemeOptions'), () => { closeDrawer(); showThemeOptions.value = true }],
  ['language', 'tabler:language', t('langSwitch') + ' · ' + (currentLang.value === 'zh' ? 'EN' : '中'), toggleLanguage],
  ['theme', '', themeTitle.value, cycleThemeMode],
  ['logout', 'tabler:logout', t('adminLogout'), () => emit('logout')]
])
</script>

<template>
  <div v-if="mobileSidebarOpen" class="fixed inset-0 z-40 bg-black/50 md:hidden" @click="closeDrawer" />
  <aside ref="sidebar" :inert="settingsPaletteOpen" :aria-label="t('adminPanel')" :class="[expanded ? 'w-[240px]' : 'w-[60px]', mobileSidebarOpen ? 'flex' : 'hidden md:flex']"
    class="admin-sidebar fixed inset-y-0 left-0 z-40 flex-col border-r border-border bg-card text-[13px] text-muted-foreground">
    <div class="flex h-14 shrink-0 items-center justify-between border-b border-border px-2">
      <span v-if="expanded" class="flex min-w-0 items-center gap-2 pl-1 font-bold text-foreground">
        <Icon icon="tabler:server-bolt" class="shrink-0 text-emerald-700 dark:text-emerald-400" width="20" />
        <span class="truncate">{{ siteTitle }}</span>
      </span>
      <button v-if="mobileSidebarOpen" type="button" data-close :aria-label="t('close')" class="grid size-11 shrink-0 place-items-center" @click="closeDrawer">
        <Icon icon="tabler:x" width="18" />
      </button>
      <button v-else type="button" class="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-muted"
        :aria-label="t(expanded ? 'sidebarCollapse' : 'sidebarExpand')" @click="toggleSidebarExpanded">
        <Icon :icon="expanded ? 'tabler:chevron-left' : 'tabler:chevron-right'" width="18" />
      </button>
    </div>
    <div class="flex flex-1 flex-col overflow-y-auto overscroll-contain" @scroll="hideMenu">
      <nav class="flex-1 space-y-1 px-2 py-3">
        <div v-for="(label, tab) in adminTabs" :key="tab"
          @mouseenter="tab === 'settings' && openMenu()" @mouseleave="tab === 'settings' && scheduleHide()">
          <FieldHelpTip block :text="t(label)" :disabled="expanded || tab === 'settings'">
            <button type="button" class="side-item" :class="{ active: active === tab }" :aria-label="t(label)" :data-tab="tab"
              :aria-current="active === tab && tab !== 'settings' ? 'page' : undefined"
              :aria-expanded="tab === 'settings' ? (expanded ? settingsGroupExpanded : flyout) : undefined"
              @click="go(tab)" @keydown.right.prevent="tab === 'settings' && openMenu(true)">
              <Icon :icon="icons[tab]" width="19" class="shrink-0" />
              <template v-if="expanded">
                <span class="flex-1 text-left">{{ t(label) }}</span>
                <span v-if="tab === 'servers'" class="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-semibold text-emerald-800 tabular-nums dark:text-emerald-300">{{ adminFleetCounts.online }}/{{ adminFleetCounts.total }}</span>
                <Icon v-if="tab === 'settings'" :icon="settingsGroupExpanded ? 'tabler:chevron-down' : 'tabler:chevron-right'" width="15" />
              </template>
            </button>
          </FieldHelpTip>
          <Teleport v-if="tab === 'settings' && (expanded ? settingsGroupExpanded : flyout)" to="body" :disabled="expanded">
            <div :ref="el => menu = el"
              :class="expanded ? 'ml-4 mt-1 border-l border-border pl-2' : 'admin-sidebar fixed left-[60px] z-40 max-h-[calc(100vh-16px)] supports-[height:100dvh]:max-h-[calc(100dvh-16px)] w-60 overflow-auto rounded-xl border border-border bg-popover p-2 text-muted-foreground shadow-lg'"
              :style="expanded ? null : { top: top + 'px' }" @mouseenter="keepMenu" @mouseleave="scheduleHide">
              <button v-for="(text, section) in settingsSections" :key="section" type="button" class="side-item sub"
                :aria-current="active === 'settings' && activeSettingsSection === section ? 'page' : undefined"
                @click="go('settings', section)">{{ t(text) }}</button>
            </div>
          </Teleport>
        </div>
      </nav>
      <div class="space-y-1 border-t border-border p-2 pb-[max(8px,env(safe-area-inset-bottom))]">
        <label v-if="hasMultipleApiBases() && expanded" class="block px-1 text-xs">{{ t('adminSiteSelector') }}
          <select v-model.number="selectedApiIndex" class="cf-select mt-1 h-9 w-full rounded-lg border border-input bg-background px-2">
            <option v-for="(base, idx) in getApiBases()" :key="idx" :value="idx">[{{ idx }}] {{ base }}</option>
          </select>
        </label>
        <FieldHelpTip block :disabled="expanded" :text="t('adminPerf')">
          <PerformancePopover sidebar :expanded="expanded" />
        </FieldHelpTip>
        <FieldHelpTip v-for="[id, icon, label, run] in utilities" :key="id" block :disabled="expanded" :text="label">
          <button type="button" :aria-label="label" class="side-item" :class="{ logout: id === 'logout' }" @click="run">
            <Icon v-if="icon" :icon="icon" width="18" class="shrink-0" />
            <ControlIcon v-else :name="themeMode" :size="18" />
            <span v-if="expanded" class="flex-1 text-left">{{ label }}</span>
          </button>
        </FieldHelpTip>
      </div>
    </div>
  </aside>
  <ThemeOptionsModal v-model:open="showThemeOptions" :api-index="selectedApiIndex" />
</template>

<style>
@reference "../../styles/main.css";
.admin-sidebar .side-item {
  @apply flex min-h-10 w-full items-center justify-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted hover:text-foreground;
}
.admin-sidebar .side-item.sub { @apply min-h-9 justify-start text-left text-[12.5px]; }
.admin-sidebar .side-item.active, .admin-sidebar .side-item[aria-current="page"] { @apply bg-accent font-semibold text-accent-foreground; }
.admin-sidebar .logout:hover { @apply bg-rose-500/10 text-rose-700 dark:text-rose-300; }
@media (width < 768px), (pointer: coarse) {
  .admin-sidebar button.side-item, .admin-sidebar button.side-item.sub { min-height: 44px; }
}
</style>
