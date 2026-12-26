import { onBeforeUnmount, ref, unref, watch } from 'vue'

let bodyScrollLockCount = 0
let savedBodyOverflow = ''
let nextLayerId = 1

/**
 * Single module-level LIFO overlay stack shared by all stacked modals, drawers,
 * popovers, command palettes and route-cleanup hooks.
 * - Capture-phase Escape closes ONLY the topmost active layer (LIFO).
 * - Route navigation / browser popstate invokes closeAllOverlayLayers() to prevent
 *   orphan drawers, stale scroll locks, or stuck `inert` backgrounds.
 */
const overlayStack = []
const routeCloseHandlers = new Set()
export const overlayModalDepth = ref(0)

function resolveDocument(doc) {
  if (doc !== undefined) return doc
  return typeof document !== 'undefined' ? document : null
}

function syncModalDepth() {
  overlayModalDepth.value = overlayStack.filter(entry => entry.lockScroll !== false).length
}

function onGlobalCaptureKeydown(e) {
  if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return
  if (overlayStack.length === 0) return
  const top = overlayStack[overlayStack.length - 1]
  if (!top) return
  e.preventDefault()
  e.stopPropagation()
  e.stopImmediatePropagation?.()
  const allowed = typeof top.canClose === 'function' ? Boolean(top.canClose()) : true
  if (allowed) {
    top.onClose?.()
  }
}

let keydownAttached = false
function syncGlobalKeydown() {
  if (typeof window === 'undefined') return
  if (overlayStack.length > 0 && !keydownAttached) {
    window.addEventListener('keydown', onGlobalCaptureKeydown, true)
    keydownAttached = true
  } else if (overlayStack.length === 0 && keydownAttached) {
    window.removeEventListener('keydown', onGlobalCaptureKeydown, true)
    keydownAttached = false
  }
}

/**
 * Reference-counted body scroll lock shared across stacked modal layers.
 * Captures the original `document.body.style.overflow` only on 0 -> 1
 * and restores it strictly on 1 -> 0 so arbitrary stacked modal open/switch/close
 * sequences never leak scroll-lock state.
 */
export function acquireBodyScrollLock(doc) {
  const targetDoc = resolveDocument(doc)
  if (!targetDoc?.body) return bodyScrollLockCount
  if (bodyScrollLockCount === 0) {
    savedBodyOverflow = targetDoc.body.style.overflow || ''
    targetDoc.body.style.overflow = 'hidden'
  }
  bodyScrollLockCount += 1
  return bodyScrollLockCount
}

export function releaseBodyScrollLock(doc) {
  if (bodyScrollLockCount <= 0) return 0
  bodyScrollLockCount -= 1
  const targetDoc = resolveDocument(doc)
  if (bodyScrollLockCount === 0) {
    if (targetDoc?.body) {
      targetDoc.body.style.overflow = savedBodyOverflow
    }
    savedBodyOverflow = ''
  }
  return bodyScrollLockCount
}

export function getBodyScrollLockCount() {
  return bodyScrollLockCount
}

export function getOverlayStackDepth() {
  return overlayStack.length
}

export function registerRouteOverlayCleanup(fn) {
  if (typeof fn !== 'function') return () => {}
  routeCloseHandlers.add(fn)
  return () => {
    routeCloseHandlers.delete(fn)
  }
}

/**
 * Closes every active overlay layer in LIFO order on route transition or browser back,
 * guaranteeing zero orphan drawers/modals, zero leaked body scroll lock, and zero stuck `inert`.
 */
export function closeAllOverlayLayers(doc) {
  const snapshot = [...overlayStack].reverse()
  for (const entry of snapshot) {
    try {
      entry.onClose?.()
    } catch {}
    try {
      entry.deactivate?.()
    } catch {}
  }
  for (const handler of [...routeCloseHandlers]) {
    try {
      handler()
    } catch {}
  }
  if (overlayStack.length === 0 && bodyScrollLockCount > 0) {
    resetBodyScrollLockForTest(doc)
  }
  syncModalDepth()
  syncGlobalKeydown()
}

export function resetBodyScrollLockForTest(doc) {
  const targetDoc = resolveDocument(doc)
  if (bodyScrollLockCount > 0 && targetDoc?.body) {
    targetDoc.body.style.overflow = savedBodyOverflow
  }
  bodyScrollLockCount = 0
  savedBodyOverflow = ''
  overlayStack.length = 0
  syncModalDepth()
  syncGlobalKeydown()
}

/**
 * Composable for secondary/stacked modals, drawers, and popovers:
 * - Joins the single module-level LIFO overlay stack so Escape closes only the topmost layer.
 * - Acquires and releases the shared ref-counted body scroll lock across open/close/unmount.
 * - Automatically closes on route transitions / browser popstate via closeAllOverlayLayers().
 */
export function useStackedModalLayer(isVisibleRef, onClose, { canClose, lockScroll = true } = {}) {
  let active = false
  const entry = {
    id: nextLayerId++,
    onClose,
    canClose,
    lockScroll,
    deactivate: null
  }

  const activate = () => {
    if (active) return
    active = true
    overlayStack.push(entry)
    syncGlobalKeydown()
    syncModalDepth()
    if (lockScroll) acquireBodyScrollLock()
  }

  const deactivate = () => {
    if (!active) return
    active = false
    const idx = overlayStack.findIndex(item => item.id === entry.id)
    if (idx >= 0) overlayStack.splice(idx, 1)
    syncGlobalKeydown()
    syncModalDepth()
    if (lockScroll) releaseBodyScrollLock()
  }
  entry.deactivate = deactivate

  watch(
    () => Boolean(unref(isVisibleRef)),
    (visible) => {
      if (visible) activate()
      else deactivate()
    },
    { immediate: true }
  )

  onBeforeUnmount(() => {
    deactivate()
  })

  return {
    activate,
    deactivate
  }
}
