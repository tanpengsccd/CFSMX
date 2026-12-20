import { onBeforeUnmount, unref, watch } from 'vue'

let bodyScrollLockCount = 0
let savedBodyOverflow = ''

function resolveDocument(doc) {
  if (doc !== undefined) return doc
  return typeof document !== 'undefined' ? document : null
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

export function resetBodyScrollLockForTest(doc) {
  const targetDoc = resolveDocument(doc)
  if (bodyScrollLockCount > 0 && targetDoc?.body) {
    targetDoc.body.style.overflow = savedBodyOverflow
  }
  bodyScrollLockCount = 0
  savedBodyOverflow = ''
}

/**
 * Composable for secondary/stacked modals (`z-[55]`+):
 * - Captures Escape on `window` in the capture phase so only the topmost modal closes.
 * - Acquires and releases the shared ref-counted body scroll lock across open/close/unmount.
 */
export function useStackedModalLayer(isVisibleRef, onClose, { canClose } = {}) {
  let active = false

  const onCaptureKeydown = (e) => {
    if (e.key !== 'Escape' || !unref(isVisibleRef)) return
    e.preventDefault()
    e.stopPropagation()
    const allowed = typeof canClose === 'function' ? Boolean(canClose()) : true
    if (allowed) {
      onClose?.()
    }
  }

  const activate = () => {
    if (active) return
    active = true
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', onCaptureKeydown, true)
    }
    acquireBodyScrollLock()
  }

  const deactivate = () => {
    if (!active) return
    active = false
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onCaptureKeydown, true)
    }
    releaseBodyScrollLock()
  }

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
