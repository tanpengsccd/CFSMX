<script setup>
import { Icon } from '@iconify/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useStackedModalLayer } from '../../composables/useStackedModalLayer.js'
import { currentLang } from '../../utils/i18n.js'

const props = defineProps({
  modelValue: { type: [String, Number], default: '' },
  options: { type: Array, default: () => [] }, // [{ value, label, keywords?, disabled? }]
  groups: { type: Array, default: () => [] }, // [{ label, options: [...] }]
  disabled: { type: Boolean, default: false },
  placeholder: { type: String, default: '' },
  ariaLabel: { type: String, default: '' },
  size: { type: String, default: 'md' }, // 'sm' | 'md'
  minWidth: { type: Number, default: 0 },
  fullWidth: { type: Boolean, default: false },
  borderless: { type: Boolean, default: false },
  searchable: { type: Boolean, default: undefined },
  searchPlaceholder: { type: String, default: '' }
})

const emit = defineEmits(['update:modelValue', 'change'])

const listboxId = `sm-list-${useId()}`
const triggerRef = ref(null)
const panelRef = ref(null)
const searchInputRef = ref(null)
const open = ref(false)
const rawQuery = ref('')
const debouncedQuery = ref('')
const composing = ref(false)
const activeIndex = ref(0)
const panelStyle = ref({})
let debounceTimer = null

const normalizedGroups = computed(() => {
  if (Array.isArray(props.groups) && props.groups.length > 0) {
    return props.groups.map(g => ({
      label: g.label || '',
      options: Array.isArray(g.options) ? g.options : []
    }))
  }
  return [{ label: '', options: Array.isArray(props.options) ? props.options : [] }]
})

const flatOptions = computed(() => normalizedGroups.value.flatMap(g => g.options))
const effectiveSearchable = computed(() =>
  typeof props.searchable === 'boolean' ? props.searchable : flatOptions.value.length > 6
)

const filteredGroups = computed(() => {
  const q = debouncedQuery.value.trim().toLowerCase()
  if (!effectiveSearchable.value || !q) return normalizedGroups.value
  const terms = q.split(/\s+/).filter(Boolean)
  return normalizedGroups.value
    .map(g => ({
      label: g.label,
      options: g.options.filter(opt => {
        const hay = `${opt.label ?? ''} ${opt.value ?? ''} ${opt.keywords ?? ''} ${g.label ?? ''}`.toLowerCase()
        return terms.every(term => hay.includes(term))
      })
    }))
    .filter(g => g.options.length > 0)
})

const visibleFlatOptions = computed(() => filteredGroups.value.flatMap(g => g.options))

const selectedOption = computed(() =>
  flatOptions.value.find(opt => opt.value === props.modelValue || String(opt.value) === String(props.modelValue)) || null
)

const displayLabel = computed(() =>
  selectedOption.value ? String(selectedOption.value.label) : (props.placeholder || '—')
)

// Definite viewport-clamped minWidth prevents w-fit × min(Npx, 100%) intrinsic lock-width drops
const triggerStyle = computed(() => {
  if (!props.minWidth || props.minWidth <= 0) return undefined
  return { minWidth: `min(${props.minWidth}px, calc(100vw - 32px))` }
})

const searchHint = computed(() =>
  props.searchPlaceholder || (currentLang.value === 'zh' ? '搜索选项…' : 'Filter options…')
)
const emptyText = computed(() =>
  currentLang.value === 'zh' ? '无匹配选项' : 'No matching options'
)

function close(restoreFocus = false) {
  if (!open.value) return
  open.value = false
  rawQuery.value = ''
  debouncedQuery.value = ''
  composing.value = false
  if (debounceTimer) clearTimeout(debounceTimer)
  if (restoreFocus) {
    nextTick(() => triggerRef.value?.focus?.({ preventScroll: true }))
  }
}

useStackedModalLayer(open, () => close(true), { lockScroll: false })

function positionPanel() {
  if (!triggerRef.value || typeof window === 'undefined') return
  const rect = triggerRef.value.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.min(Math.max(rect.width, props.minWidth || 160), vw - 16)
  const left = Math.max(8, Math.min(rect.left, vw - width - 8))
  const spaceBelow = vh - rect.bottom - 12
  const spaceAbove = rect.top - 12
  const openUp = spaceBelow < 220 && spaceAbove > spaceBelow
  const maxHeight = Math.max(140, Math.min(320, Math.floor((openUp ? spaceAbove : spaceBelow) - 8)))
  panelStyle.value = {
    position: 'fixed',
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    maxWidth: 'calc(100vw - 16px)',
    maxHeight: `${maxHeight}px`,
    ...(openUp
      ? { bottom: `${Math.round(vh - rect.top + 6)}px` }
      : { top: `${Math.round(rect.bottom + 6)}px` })
  }
}

async function openMenu() {
  if (props.disabled) return
  open.value = true
  rawQuery.value = ''
  debouncedQuery.value = ''
  const idx = visibleFlatOptions.value.findIndex(
    opt => opt.value === props.modelValue || String(opt.value) === String(props.modelValue)
  )
  activeIndex.value = idx >= 0 ? idx : 0
  await nextTick()
  positionPanel()
  if (effectiveSearchable.value) {
    searchInputRef.value?.focus?.({ preventScroll: true })
  }
}

function toggle() {
  if (open.value) close(false)
  else openMenu()
}

function selectOption(opt) {
  if (!opt || opt.disabled) return
  emit('update:modelValue', opt.value)
  emit('change', opt.value)
  close(true)
}

function handleSearchInput(e) {
  const next = e?.target?.value ?? ''
  rawQuery.value = next
  if (composing.value) return
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debouncedQuery.value = rawQuery.value
    activeIndex.value = 0
  }, 120)
}

function handleCompositionStart() {
  composing.value = true
}

function handleCompositionEnd(e) {
  composing.value = false
  if (debounceTimer) clearTimeout(debounceTimer)
  rawQuery.value = e?.target?.value ?? rawQuery.value
  debouncedQuery.value = rawQuery.value
  activeIndex.value = 0
}

function moveActive(delta) {
  const list = visibleFlatOptions.value
  if (!list.length) return
  let next = (activeIndex.value + delta + list.length) % list.length
  let guard = 0
  while (list[next]?.disabled && guard < list.length) {
    next = (next + (delta >= 0 ? 1 : -1) + list.length) % list.length
    guard++
  }
  activeIndex.value = next
}

function onTriggerKeydown(e) {
  if (props.disabled) return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    if (!open.value) openMenu()
    else if (e.key === 'ArrowDown') moveActive(1)
    else if (e.key === 'ArrowUp') moveActive(-1)
    else if (e.key === 'Enter') selectOption(visibleFlatOptions.value[activeIndex.value])
  }
}

function onPanelKeydown(e) {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    moveActive(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    moveActive(-1)
  } else if (e.key === 'Home') {
    e.preventDefault()
    activeIndex.value = 0
  } else if (e.key === 'End') {
    e.preventDefault()
    activeIndex.value = Math.max(0, visibleFlatOptions.value.length - 1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    selectOption(visibleFlatOptions.value[activeIndex.value])
  } else if (e.key === 'Tab') {
    close(false)
  }
}

function onOutsidePointerDown(e) {
  if (!open.value) return
  if (triggerRef.value?.contains?.(e.target)) return
  if (panelRef.value?.contains?.(e.target)) return
  close(false)
}

function onViewportChange() {
  if (open.value) positionPanel()
}

watch(() => props.disabled, (d) => {
  if (d) close(false)
})

onMounted(() => {
  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', onOutsidePointerDown)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
  }
})

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
  if (typeof document !== 'undefined') {
    document.removeEventListener('pointerdown', onOutsidePointerDown)
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', onViewportChange)
    window.removeEventListener('scroll', onViewportChange, true)
  }
})

function flatIndexOf(opt) {
  return visibleFlatOptions.value.indexOf(opt)
}
</script>

<template>
  <div class="sm__root relative inline-flex min-w-0 max-w-full" :class="fullWidth ? 'w-full' : ''">
    <button
      ref="triggerRef"
      type="button"
      role="combobox"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="listboxId"
      :aria-label="ariaLabel || placeholder || undefined"
      :disabled="disabled"
      :style="triggerStyle"
      class="sm__trigger inline-flex min-w-0 items-center justify-between gap-2 text-left text-xs font-medium text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-55"
      :class="[
        fullWidth ? 'w-full' : '',
        borderless
          ? 'h-full bg-transparent px-2.5'
          : [
              'rounded-lg border border-input bg-background px-2.5 hover:border-ring/70',
              size === 'sm' ? 'h-8' : 'h-9'
            ]
      ]"
      @click="toggle"
      @keydown="onTriggerKeydown"
    >
      <span class="min-w-0 flex-1 truncate">{{ displayLabel }}</span>
      <Icon
        aria-hidden="true"
        icon="tabler:chevron-down"
        width="14"
        height="14"
        class="cf-chevron shrink-0 text-muted-foreground"
      />
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="panelRef"
        :id="listboxId"
        role="listbox"
        :data-searchable="String(effectiveSearchable)"
        :aria-label="ariaLabel || placeholder || undefined"
        :style="panelStyle"
        class="sm__panel z-[65] flex flex-col overflow-hidden rounded-xl border border-border bg-popover text-xs text-popover-foreground shadow-xl shadow-slate-900/15 dark:border-white/15 dark:shadow-black/60"
        @keydown="onPanelKeydown"
      >
        <div
          v-if="effectiveSearchable"
          class="flex shrink-0 items-center gap-1.5 border-b border-border px-2.5 py-2"
        >
          <Icon aria-hidden="true" icon="tabler:search" width="14" height="14" class="shrink-0 text-muted-foreground" />
          <input
            ref="searchInputRef"
            data-select-search
            type="text"
            :value="rawQuery"
            :placeholder="searchHint"
            class="h-7 min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
            @input="handleSearchInput"
            @compositionstart="handleCompositionStart"
            @compositionend="handleCompositionEnd"
          >
          <button
            v-if="rawQuery"
            type="button"
            class="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            @click="rawQuery = ''; debouncedQuery = ''; activeIndex = 0; searchInputRef?.focus?.()"
          >
            <Icon aria-hidden="true" icon="tabler:x" width="13" height="13" />
          </button>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
          <div
            v-if="visibleFlatOptions.length === 0"
            class="px-2.5 py-4 text-center text-xs text-muted-foreground"
          >
            {{ emptyText }}
          </div>
          <template v-for="(group, gIdx) in filteredGroups" :key="gIdx">
            <div
              v-if="group.label"
              class="px-2 py-1 text-xs font-semibold text-muted-foreground"
            >
              {{ group.label }}
            </div>
            <button
              v-for="opt in group.options"
              :key="String(opt.value)"
              type="button"
              role="option"
              :disabled="opt.disabled"
              :aria-selected="opt.value === modelValue || String(opt.value) === String(modelValue)"
              class="sm__option flex min-h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45"
              :class="[
                opt.value === modelValue || String(opt.value) === String(modelValue)
                  ? 'bg-accent font-semibold text-accent-foreground'
                  : flatIndexOf(opt) === activeIndex
                    ? 'bg-muted text-foreground'
                    : 'text-foreground hover:bg-muted/75'
              ]"
              @mouseenter="activeIndex = flatIndexOf(opt)"
              @click="selectOption(opt)"
            >
              <span class="min-w-0 flex-1 truncate">{{ opt.label }}</span>
              <Icon
                v-if="opt.value === modelValue || String(opt.value) === String(modelValue)"
                aria-hidden="true"
                icon="tabler:check"
                width="14"
                height="14"
                class="shrink-0 text-emerald-700 dark:text-emerald-400"
              />
            </button>
          </template>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
@media (max-width: 767.98px) {
  .sm__trigger {
    min-height: 44px;
    font-size: 16px;
  }
  .sm__option {
    min-height: 44px;
    font-size: 14px;
  }
}
@media (pointer: coarse) {
  .sm__option {
    min-height: 44px;
  }
}
</style>
