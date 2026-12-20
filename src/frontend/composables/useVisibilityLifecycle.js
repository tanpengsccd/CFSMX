import { onBeforeUnmount, onMounted } from 'vue'

/**
 * Enforces theme-ai-prompt.md Section 3 Rule 6:
 * - When `document.hidden === true`, close active WebSockets immediately (retain static data).
 * - When visible again, perform 1 REST refresh appropriate to current page, then reconnect WS.
 */
export function useVisibilityLifecycle({ onHide, onShow }) {
  let wasHidden = Boolean(globalThis.document?.hidden)

  const handleVisibilityChange = () => {
    if (typeof document === 'undefined') return
    if (document.hidden) {
      wasHidden = true
      if (typeof onHide === 'function') onHide()
    } else if (wasHidden) {
      wasHidden = false
      if (typeof onShow === 'function') onShow()
    }
  }

  onMounted(() => {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }
  })

  onBeforeUnmount(() => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  })
}
