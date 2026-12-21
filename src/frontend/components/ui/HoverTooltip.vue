<script setup>
import { nextTick, onBeforeUnmount, ref } from 'vue'

const props = defineProps({
  placement: { type: String, default: 'top' },
  maxWidth: { type: String, default: '340px' },
  disabled: { type: Boolean, default: false }
})

const triggerRef = ref(null)
const tooltipRef = ref(null)
const open = ref(false)
const styleObj = ref({ top: '-9999px', left: '-9999px', opacity: 0 })

let showTimer = null
let hideTimer = null

const updatePosition = async () => {
  await nextTick()
  const triggerEl = triggerRef.value
  const tipEl = tooltipRef.value
  if (!triggerEl || !tipEl) return

  const rect = triggerEl.getBoundingClientRect()
  const tipRect = tipEl.getBoundingClientRect()
  const gap = 8
  const pad = 10

  let top = props.placement === 'bottom'
    ? rect.bottom + gap
    : rect.top - tipRect.height - gap

  // Flip vertically if clipped
  if (props.placement !== 'bottom' && top < pad) {
    top = rect.bottom + gap
  } else if (props.placement === 'bottom' && top + tipRect.height > window.innerHeight - pad) {
    top = rect.top - tipRect.height - gap
  }
  top = Math.max(pad, Math.min(top, window.innerHeight - tipRect.height - pad))

  let left = rect.left + (rect.width - tipRect.width) / 2
  left = Math.max(pad, Math.min(left, window.innerWidth - tipRect.width - pad))

  styleObj.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    maxWidth: props.maxWidth,
    opacity: 1
  }
}

const onEnter = event => {
  clearTimeout(showTimer)
  clearTimeout(hideTimer)
  // 混合输入设备也会在轻点后合成鼠标和焦点事件。
  if (props.disabled || event.pointerType === 'touch' || window.matchMedia('(hover: none)').matches ||
      (event.type === 'focusin' && !event.target.matches(':focus-visible'))) {
    open.value = false
    return
  }
  showTimer = setTimeout(() => {
    open.value = true
    updatePosition()
  }, 60)
}

const onLeave = () => {
  clearTimeout(showTimer)
  clearTimeout(hideTimer)
  if (!open.value) return
  hideTimer = setTimeout(() => {
    open.value = false
  }, 60)
}

onBeforeUnmount(() => {
  if (showTimer) clearTimeout(showTimer)
  if (hideTimer) clearTimeout(hideTimer)
})
</script>

<template>
  <span
    ref="triggerRef"
    class="inline-flex min-w-0 max-w-full"
    @pointerenter="onEnter"
    @pointerleave="onLeave"
    @pointercancel="onLeave"
    @focusin="onEnter"
    @focusout="onLeave"
  >
    <slot />
    <Teleport to="body">
      <div
        v-if="open && !disabled"
        ref="tooltipRef"
        role="tooltip"
        class="pointer-events-none fixed z-[90] rounded-lg border border-border/80 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg shadow-black/15 dark:shadow-black/45"
        :style="styleObj"
      >
        <slot name="content" />
      </div>
    </Teleport>
  </span>
</template>
