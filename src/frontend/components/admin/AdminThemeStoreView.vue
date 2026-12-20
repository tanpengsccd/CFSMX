<script setup>
import { Icon } from '@iconify/vue'
import { computed, onMounted, ref, watch } from 'vue'
import { showAdminToast, useAdminSession } from '../../composables/useAdminSession.js'
import { adminPost, fetchThemeStoreCatalog, normalizeGithubTreeUrl } from '../../utils/adminApi.js'
import { currentLang, t } from './i18n.js'

import { legacyThemePatch, themeCacheLabel, isAdminThemeBypassRequested } from '../../utils/themeOptions.js'
import LockedControlGuard from './LockedControlGuard.vue'

const props = defineProps({
  apiIndex: { type: Number, default: 0 }
})

const { navigateAdmin } = useAdminSession()
const passwordMissing = ref(false)
const bypassed = isAdminThemeBypassRequested()
const legacyPatch = ref({})
let generation = 0
const loading = ref(false)
const busy = ref('')
const currentThemeUrl = ref('')
const currentAdminTheme = ref('builtin')
const customAdminUrl = ref('')
const customVisitorUrl = ref('')
const visitorField = ref(null)
const invalidVisitor = computed(() => Boolean(customVisitorUrl.value && !normalizeGithubTreeUrl(customVisitorUrl.value)))
const invalidAdmin = computed(() => Boolean(customAdminUrl.value && !normalizeGithubTreeUrl(customAdminUrl.value)))
const catalog = ref([])

const load = async () => {
  const version = ++generation
  const index = props.apiIndex
  loading.value = true
  busy.value = ''
  currentThemeUrl.value = customVisitorUrl.value = customAdminUrl.value = ''
  currentAdminTheme.value = 'builtin'
  legacyPatch.value = {}
  passwordMissing.value = false
  catalog.value = []
  try {
    const cfgRes = await adminPost({ action: 'get_settings' }, index)
    if (generation !== version) return
    if (!cfgRes.error && cfgRes.data?.settings) {
      passwordMissing.value = cfgRes.data.settings.password_configured === false
      legacyPatch.value = legacyThemePatch(cfgRes.data)
      currentThemeUrl.value = cfgRes.data.settings.theme_url || ''
      currentAdminTheme.value = cfgRes.data.settings.admin_theme || 'builtin'
      customVisitorUrl.value = currentThemeUrl.value
      customAdminUrl.value = currentAdminTheme.value.startsWith('https://github.com/') ? currentAdminTheme.value : ''
    } else showAdminToast(t('loadError'), 'error')
    const themes = await fetchThemeStoreCatalog(index).catch(() => [])
    if (generation === version) catalog.value = themes
  } finally {
    if (generation === version) loading.value = false
  }
}

const clearLegacy = async () => {
  if (busy.value || passwordMissing.value || !Object.keys(legacyPatch.value).length) return
  const version = generation
  const index = props.apiIndex
  busy.value = 'legacy'
  try {
    // 清理前复查，避免覆盖另一个标签页刚选的第三方主题。
    const latest = await adminPost({ action: 'get_settings' }, index)
    if (version !== generation) return
    if (latest.error || !latest.data?.settings) return showAdminToast(t('loadError'), 'error')
    passwordMissing.value = latest.data.settings.password_configured === false
    if (passwordMissing.value) return
    const settings = legacyThemePatch(latest.data)
    for (const key of Object.keys(settings)) if (!(key in legacyPatch.value)) delete settings[key]
    if (Object.keys(settings).length) {
      const saved = await adminPost({ action: 'save_settings', settings }, index)
      if (version !== generation) return
      if (saved.error || !saved.data?.success) return showAdminToast(saved.error || t('invalidTheme'), 'error')
      showAdminToast(t('legacyCleared'), 'success')
    }
    await load()
  } finally {
    if (version === generation) busy.value = ''
  }
}

const applyAdminTheme = async (value) => {
  if (busy.value || (value === 'follow' && !currentThemeUrl.value)) return
  const version = generation
  busy.value = `admin:${value}`
  try {
    const res = await adminPost({ action: 'save_admin_theme', admin_theme: value }, props.apiIndex)
    if (version !== generation) return
    if (res.error || res.data?.success === false || res.data?.error) {
      showAdminToast(res.error || res.data?.message || t('invalidTheme'), 'error')
      return
    }
    currentAdminTheme.value = res.data?.admin_theme || value
    delete legacyPatch.value.admin_theme
    showAdminToast('Admin theme saved ✓', 'success')
  } finally {
    if (version === generation) busy.value = ''
  }
}

const previewAdminUrl = async () => {
  const url = normalizeGithubTreeUrl(customAdminUrl.value)
  if (!url) { showAdminToast('Invalid GitHub tree URL', 'error'); return }
  const res = await adminPost({ action: 'start_theme_preview', theme_url: url, scope: 'admin' }, props.apiIndex)
  if (res.error || !res.data?.preview_url) showAdminToast(res.error || 'Preview failed', 'error')
  else window.open(res.data.preview_url, '_blank', 'noopener,noreferrer')
}

const applyCustomAdmin = async () => {
  const url = normalizeGithubTreeUrl(customAdminUrl.value)
  if (!url) { showAdminToast('Invalid GitHub tree URL', 'error'); return }
  await applyAdminTheme(url)
}

const saveVisitorTheme = async (rawUrl, reset = false) => {
  const themeUrl = reset ? '' : normalizeGithubTreeUrl(rawUrl)
  if (!reset && !themeUrl) return showAdminToast(t('invalidTheme'), 'error')
  if (busy.value) return
  const version = generation
  busy.value = `visitor:${themeUrl || 'builtin'}`
  try {
    const res = await adminPost({
      action: 'save_settings',
      settings: { theme_url: themeUrl }
    }, props.apiIndex)
    if (version !== generation) return
    if (res.error || res.data?.success === false || res.data?.error) {
      showAdminToast(res.error || res.data?.message || t('invalidTheme'), 'error')
      return
    }
    currentThemeUrl.value = themeUrl
    customVisitorUrl.value = themeUrl
    delete legacyPatch.value.theme_url
    showAdminToast('Visitor theme updated ✓', 'success')
  } finally {
    if (version === generation) busy.value = ''
  }
}

const previewVisitorUrl = async (rawUrl) => {
  const url = normalizeGithubTreeUrl(rawUrl)
  if (!url) { showAdminToast('Invalid GitHub tree URL', 'error'); return }
  const res = await adminPost({ action: 'start_theme_preview', theme_url: url, scope: 'visitor' }, props.apiIndex)
  if (res.error || !res.data?.preview_url) showAdminToast(res.error || 'Preview failed', 'error')
  else window.open(res.data.preview_url, '_blank', 'noopener,noreferrer')
}

const getThemeDesc = (theme) => {
  const desc = theme?.description
  if (!desc || typeof desc !== 'object') return ''
  return currentLang.value === 'zh' ? (desc['zh-CN'] || desc.en || '') : (desc.en || desc['zh-CN'] || '')
}

const getThemeLatestUrl = (theme) => {
  const v = Array.isArray(theme?.versions) && theme.versions[0]
  if (v?.theme_url) return v.theme_url
  if (theme?.url && theme?.branch) return `${theme.url.replace(/\/$/, '')}/tree/${theme.branch}`
  return ''
}

watch(() => props.apiIndex, load)
onMounted(load)
</script>

<template>
  <div class="mx-auto w-full max-w-[1080px] space-y-6 px-4 py-6 sm:px-6 text-xs">
    <aside v-if="Object.keys(legacyPatch).length" role="status" class="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-accent p-4 text-accent-foreground">
      <span class="min-w-0 flex-1 basis-64 leading-5">{{ t('legacyThemeNotice') }}</span>
      <LockedControlGuard :locked="passwordMissing" :reason="t('passwordNeeded')" :block="false"
        :action-label="t('navAccount')" :action="() => navigateAdmin('account')">
        <button type="button" class="min-h-11 rounded-lg border border-input bg-card px-3 font-medium text-foreground hover:bg-muted disabled:opacity-50"
          :disabled="Boolean(busy)" @click="clearLegacy">{{ t('clearLegacyTheme') }}</button>
      </LockedControlGuard>
    </aside>
    <!-- Section 1: Gen-2 Admin Console Theme -->
    <section class="rounded-xl border border-border bg-card p-6 space-y-4">
      <div class="flex flex-wrap items-start justify-between gap-2 border-b border-border/60 pb-3.5">
        <div>
          <h2 class="text-base font-bold text-foreground">{{ t('themeAdminTitle') }}</h2>
          <p class="mt-0.5 text-muted-foreground">{{ t('themeAdminDesc') }}</p>
        </div>
        <span :class="{ 'font-bold': bypassed }" class="rounded-lg bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">
          {{ t('themeEmergencyHint') }} <code class="font-mono text-emerald-600 dark:text-emerald-400">/admin?adminTheme=builtin</code>
        </span>
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div
          class="flex flex-col justify-between rounded-xl border p-4 transition-colors"
          :class="currentAdminTheme === 'builtin' ? 'border-emerald-500 bg-accent/40' : 'border-border bg-muted/20'"
        >
          <div>
            <div class="flex items-center justify-between gap-2">
              <span class="min-w-0 font-bold text-foreground">{{ t('themeAdminBuiltin') }}</span>
              <span v-if="currentAdminTheme === 'builtin'" class="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">{{ t('themeActiveBadge') }}</span>
            </div>
            <p class="mt-1 text-muted-foreground">Emerald Light</p>
          </div>
          <button
            type="button"
            :disabled="currentAdminTheme === 'builtin' || Boolean(busy)"
            class="mt-3 h-8 w-fit rounded-lg border border-border bg-card px-3 font-medium text-foreground hover:bg-muted disabled:opacity-50"
            @click="applyAdminTheme('builtin')"
          >
            {{ t('themeApplyBtn') }}
          </button>
        </div>

        <div
          class="flex flex-col justify-between rounded-xl border p-4 transition-colors"
          :class="currentAdminTheme === 'follow' ? 'border-emerald-500 bg-accent/40' : 'border-border bg-muted/20'"
        >
          <div>
            <div class="flex items-center justify-between gap-2">
              <span class="min-w-0 font-bold text-foreground">{{ t('themeAdminFollow') }}</span>
              <span v-if="currentAdminTheme === 'follow'" class="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">{{ t('themeActiveBadge') }}</span>
            </div>
            <p class="mt-1 text-muted-foreground">{{ t('themeAdminFollowHint') }}</p>
          </div>
          <LockedControlGuard :locked="!currentThemeUrl" :reason="t('themeRequired')" :action-label="t('themeVisitorTitle')" :action="() => visitorField?.focus()">
          <button
            type="button"
            :disabled="currentAdminTheme === 'follow' || Boolean(busy)"
            class="mt-3 h-8 w-fit rounded-lg bg-emerald-600 px-3 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-slate-950"
            @click="applyAdminTheme('follow')"
          >
            {{ t('themeApplyBtn') }}
          </button>
          </LockedControlGuard>
        </div>
      </div>

      <div class="flex flex-wrap gap-2 pt-1">
        <input v-model.trim="customAdminUrl" :aria-invalid="invalidAdmin" type="text" :placeholder="t('themeAdminCustomPlaceholder')" class="h-9 flex-1 min-w-0 basis-52 rounded-lg border border-input bg-background px-3 font-mono text-foreground">
        <button type="button" :disabled="invalidAdmin || !customAdminUrl" class="h-9 rounded-lg border border-border bg-card px-3 font-medium text-foreground hover:bg-muted disabled:opacity-50" @click="previewAdminUrl">{{ t('themePreviewBtn') }}</button>
        <button type="button" :disabled="invalidAdmin || !customAdminUrl || Boolean(busy)" class="h-9 rounded-lg bg-emerald-600 px-4 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-slate-950" @click="applyCustomAdmin">{{ t('themeApplyBtn') }}</button>
        <p v-if="invalidAdmin" role="alert" class="basis-full text-rose-800 dark:text-rose-200">{{ t('invalidTheme') }}</p>
      </div>
    </section>

    <!-- Section 2: Visitor Dashboard Themes -->
    <section class="rounded-xl border border-border bg-card p-6 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3.5">
        <h2 class="text-base font-bold text-foreground">{{ t('themeVisitorTitle') }}</h2>
        <span v-if="currentLang === 'zh'" class="text-muted-foreground">{{ themeCacheLabel(currentThemeUrl) }}</span>
        <button v-if="currentThemeUrl" type="button" :disabled="Boolean(busy)" class="h-8 rounded-lg border border-border bg-card px-3 font-medium text-foreground hover:bg-muted" @click="saveVisitorTheme('', true)">
          {{ t('themeResetBuiltinBtn') }}
        </button>
      </div>

      <div class="flex flex-wrap gap-2">
        <input ref="visitorField" v-model.trim="customVisitorUrl" :aria-invalid="invalidVisitor" type="text" :placeholder="t('themeAdminCustomPlaceholder')" class="h-9 flex-1 min-w-0 basis-52 rounded-lg border border-input bg-background px-3 font-mono text-foreground">
        <button type="button" :disabled="invalidVisitor || !customVisitorUrl" class="h-9 rounded-lg border border-border bg-card px-3 font-medium text-foreground hover:bg-muted disabled:opacity-50" @click="previewVisitorUrl(customVisitorUrl)">{{ t('themePreviewBtn') }}</button>
        <button type="button" :disabled="invalidVisitor || !customVisitorUrl || Boolean(busy)" class="h-9 rounded-lg bg-emerald-600 px-4 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-slate-950" @click="saveVisitorTheme(customVisitorUrl)">{{ t('themeApplyBtn') }}</button>
        <p v-if="invalidVisitor" role="alert" class="basis-full text-rose-800 dark:text-rose-200">{{ t('invalidTheme') }}</p>
      </div>

      <div v-if="loading" class="py-8 text-center text-muted-foreground">{{ t('loading') }}</div>
      <div v-else-if="catalog.length" class="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2 lg:grid-cols-3">
        <div v-for="theme in catalog" :key="theme.id" class="flex flex-col overflow-hidden rounded-xl border border-border bg-muted/20">
          <div class="aspect-video w-full overflow-hidden bg-muted">
            <img v-if="theme.cover" :src="theme.cover" :alt="theme.title" class="size-full object-cover">
          </div>
          <div class="flex flex-1 flex-col p-3.5">
            <div class="flex items-center justify-between gap-2">
              <h3 class="truncate font-bold text-foreground">{{ theme.title }}</h3>
              <span v-if="theme.author" class="text-[11px] text-muted-foreground">{{ theme.author }}</span>
            </div>
            <p class="mt-1 line-clamp-2 flex-1 text-muted-foreground">{{ getThemeDesc(theme) }}</p>
            <div class="mt-3 flex gap-2">
              <button v-if="getThemeLatestUrl(theme)" type="button" class="h-7 flex-1 rounded-lg border border-border bg-card text-[11px] font-medium hover:bg-muted" @click="previewVisitorUrl(getThemeLatestUrl(theme))">{{ t('themePreviewBtn') }}</button>
              <button v-if="getThemeLatestUrl(theme)" type="button" class="h-7 flex-1 rounded-lg bg-emerald-600 text-[11px] font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-slate-950" @click="saveVisitorTheme(getThemeLatestUrl(theme))">{{ t('themeApplyBtn') }}</button>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
