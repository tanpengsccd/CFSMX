/**
 * Responsive viewport & overlay-vs-new-tab helpers.
 *
 * Design Norm (see .stitch/DESIGN.md & AGENTS.md):
 * - Wide / desktop viewports: secondary actions (such as node editing from a detail
 *   modal or detail page) open in-place as a stacked modal so live telemetry context
 *   is never interrupted.
 * - Narrow viewports (< 768px) or coarse-pointer touch devices: degrade to opening
 *   the target URL in a new browser tab (`noopener,noreferrer`) to prevent cramped
 *   multi-layer form modals on small screens.
 */

export const NARROW_VIEWPORT_BREAKPOINT_PX = 768

export function isNarrowViewport(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false
  const isCoarsePointer = typeof win.matchMedia === 'function'
    && Boolean(win.matchMedia('(pointer: coarse)')?.matches)
  const width = Number(win.innerWidth)
  const isSmallViewport = Number.isFinite(width) && width > 0 && width < NARROW_VIEWPORT_BREAKPOINT_PX
  return isCoarsePointer || isSmallViewport
}

export function shouldOpenEditInNewTab(win = typeof window !== 'undefined' ? window : null) {
  return isNarrowViewport(win)
}

export function openUrlInNewTab(url, win = typeof window !== 'undefined' ? window : null) {
  if (!url || !win || typeof win.open !== 'function') return false
  win.open(url, '_blank', 'noopener,noreferrer')
  return true
}

// Layout uses available CSS pixels, independent of the editing input device.
export function layoutBand(width) {
  return width < NARROW_VIEWPORT_BREAKPOINT_PX ? 's' : width < 1024 ? 'm' : 'l'
}

export function resolveView(band, choice, themeDefault, displayMode) {
  if (band === 's') return 'card'
  if (choice === 'card' || choice === 'list') return choice
  if (band === 'm') return 'list'
  if (themeDefault === 'list' || themeDefault === 'card') return themeDefault
  return ['bar', 'ring'].includes(displayMode) ? 'card' : 'list'
}

// Guard only host navigation. Leave native keyboard activation and scrolling alone.
export function hostActivation() {
  let start
  let moved = false
  const check = e => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) moved = true
  }
  return {
    pointerdown(e) {
      start = { x: e.clientX, y: e.clientY }
      moved = false
    },
    pointermove: check,
    pointercancel() {
      start = null
      moved = false
    },
    clickCapture(e) {
      if (!e.detail) return
      check(e)
      start = null
      if (moved) {
        moved = false
        e.preventDefault()
        e.stopPropagation()
        return
      }
      // Only genuine non-interactive space delegates to the native host button.
      if (e.target.closest('button,a,input,select,label,summary,details,[role="separator"]')) return
      if (window.getSelection()?.isCollapsed === false) return
      e.currentTarget.querySelector('[data-host]:not(:disabled)')?.click()
    }
  }
}
