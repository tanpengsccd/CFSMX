<script setup>
import { Icon } from '@iconify/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAdminSession } from '../../composables/useAdminSession.js'
import { currentLang, t } from '../../utils/i18n.js'

import { settingsCatalog } from './settingsCatalog.js'
import { jumpToSetting } from './settingFocus.js'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'

const router = useRouter()
const route = useRoute()
const {
  settingsPaletteOpen,
  closeSettingsPalette,
  openSettingsPalette,
  navigateAdmin,
  selectedApiIndex, mobileSidebarOpen
} = useAdminSession()

const inputRef = ref(null)
const query = ref('')
const activeIndex = ref(0)

const icons = {
  cloudflare: 'tabler:cloud', notifications: 'tabler:bell', display: 'tabler:palette', security: 'tabler:shield-lock',
  account: 'tabler:user-shield', ping: 'tabler:radar-2', servers: 'tabler:server-2', settings: 'tabler:settings',
  database: 'tabler:database', apiMcp: 'tabler:plug-connected', themeStore: 'tabler:brush'
}
const CATALOG = settingsCatalog.map(item => ({ ...item, icon: icons[item.section || item.tab] }))
useStackedModalLayer(settingsPaletteOpen, closeSettingsPalette)
let previous
const filteredItems = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return CATALOG
  const terms = q.split(/\s+/).filter(Boolean)
  return CATALOG.filter((item) => {
    const haystack = [
      item.titleZh,
      item.titleEn,
      item.groupZh,
      item.groupEn,
      item.pathZh,
      item.pathEn,
      item.keywords
    ].join(' ').toLowerCase()
    return terms.every(term => haystack.includes(term))
  })
})

const groupedResults = computed(() => {
  const isZh = currentLang.value === 'zh'
  const groups = []
  const map = new Map()

  for (const item of filteredItems.value) {
    const groupLabel = isZh ? item.groupZh : item.groupEn
    if (!map.has(groupLabel)) {
      const entry = { label: groupLabel, items: [] }
      map.set(groupLabel, entry)
      groups.push(entry)
    }
    map.get(groupLabel).items.push(item)
  }
  let index = 0
  return groups.map(group => ({ ...group, items: group.items.map(item => ({ ...item, flatIndex: index++ })) }))
})

watch(query, () => {
  activeIndex.value = 0
})

watch(settingsPaletteOpen, async (isOpen) => {
  if (!isOpen) {
    await nextTick()
    previous?.focus({ preventScroll: true })
    return
  }
  previous = document.activeElement
  query.value = ''
  activeIndex.value = 0
  await nextTick()
  inputRef.value?.focus()
})

const badgeMeta = (type) => {
  if (type === 'switch') return { label: t('cmdkBadgeSwitch'), cls: 'border-border bg-muted/60 text-muted-foreground', lock: false }
  if (type === 'action') return { label: t('cmdkBadgeAction'), cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300', lock: false }
  if (type === 'locked') return { label: t('cmdkBadgeLocked'), cls: 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300', lock: true }
  if (type === 'page') return { label: t('cmdkBadgePage'), cls: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300', lock: false }
  return { label: t('cmdkBadgeInput'), cls: 'border-border bg-muted/60 text-muted-foreground', lock: false }
}

const selectItem = async (item) => {
  if (!item) return
  closeSettingsPalette()
  if (item.tab === 'servers') {
    navigateAdmin('servers')
    if (route.path !== '/admin' && route.path !== '/') {
      await router.push('/')
    }
    return
  }
  const section = item.section || (item.tab === 'settings' ? 'display' : '')
  if (item.badgeType === 'page') navigateAdmin(item.tab, section)
  else jumpToSetting(item.id, section, item.tab)
  if (route.path !== '/admin') {
    await router.push({ path: '/admin', query: { tab: item.tab, section: section || undefined, apiIndex: selectedApiIndex.value || undefined } })
  }
}

watch(activeIndex, async index => {
  await nextTick()
  document.querySelector(`[data-command-index="${index}"]`)?.scrollIntoView({ block: 'nearest' })
})

const handleKeydown = (e) => {
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
  if (!settingsPaletteOpen.value && (mobileSidebarOpen.value || e.target.closest?.('input,textarea,select,[contenteditable=true]') ||
      document.querySelector('dialog[open],[aria-modal=true]'))) return
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    if (settingsPaletteOpen.value) closeSettingsPalette()
    else openSettingsPalette()
    return
  }
  if (!settingsPaletteOpen.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    closeSettingsPalette()
    return
  }
  const len = filteredItems.value.length
  if (len === 0) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % len
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + len) % len
  } else if (e.key === 'Enter') {
    e.preventDefault()
    selectItem(groupedResults.value.flatMap(group => group.items)[activeIndex.value])
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  closeSettingsPalette()
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <Teleport to="body">

      <div
        v-if="settingsPaletteOpen"
        class="fixed inset-0 z-[70] flex items-start justify-center bg-black/45 px-4 pt-[12vh] supports-[height:100dvh]:pt-[12dvh] backdrop-blur-[3px]"
        @click.self="closeSettingsPalette"
      >
        <div
          role="dialog" :aria-label="t('cmdkTriggerPlaceholder')"
          aria-modal="true"
          class="w-full max-w-[600px] overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        >
          <!-- Search Bar -->
          <div class="flex h-13 items-center gap-2.5 border-b border-border/80 px-4">
            <Icon icon="tabler:search" width="18" height="18" class="shrink-0 text-muted-foreground" />
            <input
              ref="inputRef"
              v-model="query"
              type="text"
              :placeholder="t('cmdkSearchPlaceholder')"
              class="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            >
            <button
              v-if="query"
              type="button"
              class="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              @click="query = ''"
            >
              <Icon icon="tabler:x" width="14" height="14" />
            </button>
            <kbd class="rounded-md border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-muted-foreground">
              Esc
            </kbd>
          </div>

          <!-- Results List -->
          <div class="max-h-[54vh] supports-[height:100dvh]:max-h-[54dvh] overflow-y-auto px-2 py-2">
            <div v-if="groupedResults.length === 0" class="py-12 text-center text-xs text-muted-foreground">
              {{ t('cmdkNoResults') }}
            </div>

            <div v-for="group in groupedResults" :key="group.label" class="mb-2 last:mb-0">
              <div class="px-2.5 py-1.5 text-[11px] font-semibold text-muted-foreground">
                {{ group.label }} ({{ group.items.length }})
              </div>
              <button
                v-for="item in group.items"
                :key="item.id" :data-command-index="item.flatIndex"
                type="button"
                class="flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors"
                :class="item.flatIndex === activeIndex
                  ? 'bg-accent text-accent-foreground'
                  : 'text-foreground hover:bg-muted/70'"
                @mouseenter="activeIndex = item.flatIndex"
                @click="selectItem(item)"
              >
                <div class="flex min-w-0 items-center gap-3">
                  <span
                    class="flex size-8 shrink-0 items-center justify-center rounded-lg border"
                    :class="item.flatIndex === activeIndex
                      ? 'border-emerald-500/35 bg-background text-emerald-600 dark:text-emerald-400'
                      : 'border-border/70 bg-muted/40 text-muted-foreground'"
                  >
                    <Icon :icon="item.icon" width="16" height="16" />
                  </span>
                  <div class="min-w-0">
                    <div class="text-xs font-semibold wrap-anywhere">
                      {{ currentLang === 'zh' ? item.titleZh : item.titleEn }}
                    </div>
                    <div class="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {{ currentLang === 'zh' ? item.pathZh : item.pathEn }}
                    </div>
                  </div>
                </div>

                <div class="hidden shrink-0 items-center gap-2 sm:flex">
                  <span
                    class="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium"
                    :class="badgeMeta(item.badgeType).cls"
                  >
                    <Icon v-if="badgeMeta(item.badgeType).lock" icon="tabler:lock" width="10" height="10" />
                    <span>{{ badgeMeta(item.badgeType).label }}</span>
                  </span>
                  <span
                    v-if="item.flatIndex === activeIndex"
                    class="font-mono text-xs text-emerald-600 dark:text-emerald-400"
                  >
                    ↵
                  </span>
                </div>
              </button>
            </div>
          </div>

          <!-- Keyboard Navigation Footer -->
          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-muted/40 px-4 py-2 text-[11px] text-muted-foreground">
            <span>{{ t('cmdkFooterNav') }}</span>
            <span class="hidden sm:inline">{{ t('cmdkFooterHint') }}</span>
          </div>
        </div>
      </div>

  </Teleport>
</template>
