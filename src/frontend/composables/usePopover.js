import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isNarrowViewport } from '../utils/viewport.js'

export function usePopover() {
  const root = ref(null)
  const panel = ref(null)
  const open = ref(false)
  const narrow = ref(isNarrowViewport())
  const resize = () => { narrow.value = isNarrowViewport() }
  const outside = e => {
    if (!root.value?.contains(e.target) && !panel.value?.contains(e.target)) open.value = false
  }
  const escape = e => {
    if (open.value && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      open.value = false
      root.value?.querySelector('button')?.focus()
    }
  }
  watch(open, async visible => {
    await nextTick()
    if (visible && narrow.value) panel.value?.querySelector('button')?.focus()
  })
  onMounted(() => {
    window.addEventListener('resize', resize)
    document.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', escape, true)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('resize', resize)
    document.removeEventListener('pointerdown', outside)
    window.removeEventListener('keydown', escape, true)
  })
  return { root, panel, open, narrow }
}
