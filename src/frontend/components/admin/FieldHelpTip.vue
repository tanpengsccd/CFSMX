<script>
let recent = 0
</script>

<script setup>
import { Icon } from '@iconify/vue'
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'

const props = defineProps({ text: { type: String, required: true }, block: Boolean, disabled: Boolean })
const id = useId()
const trigger = ref(null)
const bubble = ref(null)
const open = ref(false)
const style = ref({})
let timer
let pinned = false

function position() {
  if (!bubble.value || !trigger.value) return
  const r = trigger.value.getBoundingClientRect()
  if (!r.width || r.bottom < 0 || r.top > innerHeight) return hide()
  const { offsetWidth: width, offsetHeight: height } = bubble.value
  const above = r.top >= height + 16
  const x = Math.max(8, Math.min(innerWidth - width - 8, r.left + (r.width - width) / 2))
  const y = Math.max(8, Math.min(innerHeight - height - 8, above ? r.top - height - 8 : r.bottom + 8))
  style.value = { left: x + 'px', top: y + 'px', transformOrigin: above ? 'center bottom' : 'center top' }
}
function hide() {
  clearTimeout(timer)
  if (open.value) recent = Date.now()
  pinned = open.value = false
}
function show() {
  if (props.disabled) return
  clearTimeout(timer)
  open.value = true
  nextTick(position)
}
function hover(e) {
  if (props.disabled || e.pointerType !== 'mouse' || open.value) return
  timer = setTimeout(show, Date.now() - recent < 300 ? 0 : 160)
}
function outside(e) {
  if (!trigger.value?.contains(e.target)) hide()
}
function escape(e) {
  if (e.key === 'Escape') {
    e.stopPropagation()
    hide()
  }
}
watch(open, (visible, _, cleanup) => {
  if (!visible) return
  const events = { resize: position, scroll: position, pointerdown: outside, keydown: escape }
  for (const [type, fn] of Object.entries(events)) window.addEventListener(type, fn, true)
  cleanup(() => {
    for (const [type, fn] of Object.entries(events)) window.removeEventListener(type, fn, true)
  })
})
onBeforeUnmount(hide)
</script>

<template>
  <span ref="trigger" :class="block ? 'block min-w-0' : 'inline-flex align-middle'"
    @pointerenter="hover" @pointerleave="!pinned && hide()" @focusin="show" @focusout="hide">
    <slot :described-by="id">
      <button type="button" class="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        :aria-label="props.text" :aria-describedby="open ? id : undefined"
        @click.stop.prevent="pinned ? hide() : (show(), pinned = true)">
        <Icon icon="tabler:help-circle" width="16" />
      </button>
    </slot>
    <Teleport to="body">
      <div v-if="open && !disabled" :id="id" ref="bubble" role="tooltip" :style="style"
        class="field-tip pointer-events-none fixed z-[90] max-w-[min(21rem,calc(100vw-16px))] rounded-lg border border-white/20 px-3 py-2 text-xs leading-5 whitespace-normal shadow-lg">
        {{ text }}
      </div>
    </Teleport>
  </span>
</template>

<style scoped>
.field-tip { background: var(--inverse-bg); color: var(--inverse-fg); }
@media (prefers-reduced-motion: no-preference) {
  .field-tip { transition: transform 125ms cubic-bezier(.23,1,.32,1), opacity 125ms ease; }
  @starting-style { .field-tip { transform: scale(.97); opacity: 0; } }
}
</style>
