<script setup>
import { computed, inject, provide } from 'vue'
import { Icon } from '@iconify/vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import FieldHelpTip from './FieldHelpTip.vue'

const props = defineProps({
  locked: Boolean,
  hideLockIcon: Boolean,
  reason: { type: String, required: true },
  block: { type: Boolean, default: true },
  actionLabel: String,
  action: Function,
  href: String,
  secondaryLabel: String,
  secondaryAction: Function,
  visibleReason: { type: Boolean, default: true }
})
// 祖先已整体锁定时，只渲染一层可聚焦锁罩。
const inherited = inject('ancestorLocked', null)
const locked = computed(() => props.locked && !inherited?.value)
provide('ancestorLocked', computed(() => props.locked || inherited?.value))
</script>

<template>
  <div class="min-w-0 max-w-full" :class="block ? 'block w-full' : 'inline-block'">
    <div class="relative" :class="{ 'pr-7': locked && !hideLockIcon }">
      <fieldset :disabled="locked" :inert="locked" class="min-w-0" :class="{ 'pointer-events-none select-none opacity-65': locked }">
        <slot />
      </fieldset>
      <FieldHelpTip v-if="locked" block class="absolute inset-0" :text="reason">
        <button type="button" data-lock-trigger class="flex size-full cursor-not-allowed justify-end rounded-lg"
          :class="block ? 'items-start' : 'items-center'"
          :aria-label="reason" @click.stop.prevent="showAdminToast(reason, 'error')">
          <span v-if="!hideLockIcon" class="rounded-md bg-amber-500/10 p-1 text-amber-800 dark:text-amber-300">
            <Icon icon="tabler:lock" width="15" />
          </span>
        </button>
      </FieldHelpTip>
    </div>
    <div v-if="locked" class="flex flex-wrap items-center gap-x-3 text-xs leading-5 wrap-anywhere">
      <span v-if="visibleReason" class="mt-1 text-amber-900 dark:text-amber-200">{{ reason }}</span>
      <a v-if="href" class="unlock" :href="href" target="_blank" rel="noopener noreferrer">{{ actionLabel }} <Icon aria-hidden="true" icon="tabler:external-link" width="13" class="shrink-0" /></a>
      <button v-else-if="action && actionLabel" type="button" class="unlock" @click.stop="action()">{{ actionLabel }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></button>
      <button v-if="secondaryAction && secondaryLabel" type="button" class="unlock" @click.stop="secondaryAction()">{{ secondaryLabel }} <Icon aria-hidden="true" icon="tabler:arrow-up-right" width="13" class="shrink-0" /></button>
    </div>
  </div>
</template>

<style scoped>
@reference "../../styles/main.css";
.unlock { @apply inline-flex items-center gap-1 min-h-11 rounded-md font-semibold text-emerald-800 hover:underline sm:min-h-9 dark:text-emerald-300; }
</style>
