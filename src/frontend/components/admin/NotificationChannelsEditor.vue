<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { Icon } from '@iconify/vue'
import {
  NOTIFICATION_CHANNEL_TYPES, NOTIFICATION_CHANNELS_MAX, normalizeNotificationChannel
} from '../../../shared/notificationChannels.js'
import { adminPost } from '../../utils/adminApi.js'
import { checkChannelDraft, hasEnabledNotificationChannel } from './dependencies.js'
import { t } from './i18n.js'
import LockedControlGuard from './LockedControlGuard.vue'
import DangerConfirmModal from './DangerConfirmModal.vue'
import NotificationChannelFields from './NotificationChannelFields.vue'

const channels = defineModel({ type: Array, required: true })
const props = defineProps({ apiIndex: Number, context: Object, saved: Array })
const icons = {
  telegram: 'tabler:brand-telegram', feishu: 'tabler:feather', dingtalk: 'tabler:brand-dingtalk',
  wecom: 'tabler:brand-wechat', bark: 'tabler:device-mobile-message', smtp: 'tabler:mail',
  serverchan: 'tabler:send', wxpusher: 'tabler:message-forward', gotify: 'tabler:bell-ringing',
  onebot: 'tabler:robot', webhook: 'tabler:webhook'
}
const choosing = ref(false)
const picker = ref(null)
const expanded = reactive(new Set())
const receipts = reactive(new Map())
const confirm = ref(null)
const enabled = computed(() => channels.value.filter(ch => ch.enabled))
const ready = computed(() => hasEnabledNotificationChannel({ notification_channels: channels.value }))
const full = computed(() => channels.value.length >= NOTIFICATION_CHANNELS_MAX)
const pending = computed(() => [...receipts.values()].some(item => item.busy))

function update(channel, patch) {
  receipts.delete(channel.id)
  channels.value = channels.value.map(ch => ch.id === channel.id ? { ...ch, ...patch } : ch)
}
function toggle(id) {
  if (expanded.has(id)) expanded.delete(id)
  else expanded.add(id)
}
async function add(type) {
  if (full.value) return
  const id = 'ch_' + Array.from(crypto.getRandomValues(new Uint32Array(3)), n => n.toString(36)).join('_')
  const channel = normalizeNotificationChannel({ id, type, enabled: false, name: t('channel_' + type) })
  channels.value = [channel, ...channels.value]
  choosing.value = false
  expanded.add(id)
  await nextTick()
  const name = document.getElementById('name-' + id)
  name?.focus({ preventScroll: true })
  name?.select()
  const motions = picker.value?.getAnimations?.() || []
  await Promise.allSettled(motions.map(animation => animation.finished))
  if (document.activeElement === name) name.scrollIntoView({ block: 'nearest' })
}
async function remove(channel) {
  if (!await confirm.value.confirm(t('removeChannel'), channel.name || t('channel_' + channel.type), t('removeImpact'))) return
  channels.value = channels.value.filter(ch => ch.id !== channel.id)
  expanded.delete(channel.id)
  receipts.delete(channel.id)
}
watch(channels, (next, before) => {
  for (const channel of before) {
    if (!next.includes(channel)) receipts.delete(channel.id)
  }
})
watch(() => [props.context?.notification_language, props.context?.notification_timezone, props.context?.notification_template],
  (now, before) => { if (now.some((value, index) => value !== before[index])) receipts.clear() })

async function testChannels(single) {
  if (pending.value) return
  const request = Symbol()
  const targets = (single ? [single] : enabled.value).filter(channel => {
    const check = checkChannelDraft(channel)
    receipts.set(channel.id, check.valid ? { busy: true, request } : { error: check.error })
    if (!check.valid) expanded.add(channel.id)
    return check.valid
  })
  if (!targets.length) return
  let response
  try {
    const draft = single ? { channel: single } : { notification_channels: targets }
    response = await adminPost({ action: 'send_test_notification', ...props.context, ...draft }, props.apiIndex, { timeoutMs: 60000 })
  } catch {
    response = { error: t('channelFailed') }
  }
  for (const channel of targets) {
    // 用户可能已更改、删除或重新加载草稿，旧回执不可覆盖新状态。
    if (receipts.get(channel.id)?.request !== request) continue
    if (!channels.value.includes(channel)) {
      receipts.delete(channel.id)
      continue
    }
    const result = response.data?.results?.find(item => item.id === channel.id)
    receipts.set(channel.id, result || { error: response.data?.message || response.message || response.error || t('channelFailed') })
  }
}
</script>

<template>
  <div class="min-w-0">
    <div class="flex flex-wrap items-center gap-2">
      <span class="mr-auto rounded-full bg-muted px-3 py-1.5 font-medium tabular-nums">{{ t('enabledCount') }} {{ enabled.length }} / {{ channels.length }}</span>
      <LockedControlGuard :locked="full" :reason="t('channelLimit')" :block="false">
        <button type="button" class="action" :aria-expanded="choosing" aria-controls="channel-picker" @click="choosing = !choosing">
          <Icon icon="tabler:plus" width="16" />{{ t('addChannel') }}
        </button>
      </LockedControlGuard>
      <LockedControlGuard :locked="!ready" :reason="t('notifLockNeedChannel')" :block="false" :visible-reason="false">
        <button type="button" class="action" :disabled="pending" @click="testChannels()">
          <Icon icon="tabler:send" width="15" />{{ t('testEnabled') }}
        </button>
      </LockedControlGuard>
    </div>
    <div id="channel-picker" ref="picker" class="cf-collapse-grid" :data-open="choosing" :inert="!choosing">
      <div class="cf-collapse-inner">
        <div class="grid grid-cols-1 gap-2 pt-4 sm:grid-cols-2 xl:grid-cols-3">
          <button v-for="type in NOTIFICATION_CHANNEL_TYPES" :key="type" type="button" @click="add(type)"
            class="flex items-center gap-3 rounded-xl border border-border p-3 text-left hover:border-emerald-600 hover:bg-accent">
            <Icon :icon="icons[type]" width="20" class="shrink-0 text-emerald-700 dark:text-emerald-300" />
            <span><strong class="block text-[13px]">{{ t('channel_' + type) }}</strong>
              <span class="mt-1 block text-muted-foreground">{{ t('summary_' + type) }}</span>
            </span>
          </button>
        </div>
      </div>
    </div>
    <p v-if="!channels.length && !choosing" class="mt-4 rounded-lg bg-muted/60 p-3 text-muted-foreground">{{ t('emptyChannels') }}</p>
    <article v-for="ch in channels" :key="ch.id" class="mt-3 min-w-0 rounded-xl border border-border">
      <div class="flex flex-wrap items-center gap-2 p-3">
        <div class="flex min-w-0 flex-1 basis-56 items-center gap-2">
          <Icon :icon="icons[ch.type]" width="20" class="shrink-0" />
          <input :id="'name-' + ch.id" :value="ch.name" maxlength="80" :aria-label="t('channelName')" :placeholder="t('channelName')"
            class="min-h-9 min-w-0 flex-1 rounded-md border border-transparent px-1 text-sm font-semibold hover:border-input focus:border-input"
            @input="update(ch, { name: $event.target.value })">
          <span class="rounded-md bg-muted px-2 py-1 text-muted-foreground">{{ t('channel_' + ch.type) }}</span>
        </div>
        <div class="ml-auto flex max-w-full flex-wrap items-center gap-2">
          <label class="flex min-h-9 cursor-pointer items-center gap-1.5">
            <input type="checkbox" class="channel-toggle" :aria-label="t('channelSwitch') + ch.name" :checked="ch.enabled" @change="update(ch, { enabled: $event.target.checked })">
            {{ t(ch.enabled ? 'channelOn' : 'channelDraft') }}
          </label>
          <button type="button" class="action" :disabled="pending" @click="testChannels(ch)">{{ t('testChannel') }}</button>
          <button type="button" class="action !px-2" :aria-label="t('removeChannel')" @click="remove(ch)">
            <Icon icon="tabler:trash" width="16" class="text-rose-700 dark:text-rose-300" />
          </button>
          <button type="button" class="action !px-2" :aria-expanded="expanded.has(ch.id)" :aria-controls="'fields-' + ch.id"
            :aria-label="t('channel_' + ch.type)" @click="toggle(ch.id)">
            <Icon icon="tabler:chevron-down" width="16" class="cf-chevron" />
          </button>
        </div>
      </div>
      <div aria-live="polite">
        <p v-if="receipts.has(ch.id)" class="mx-3 mb-3 rounded-lg px-3 py-2"
          :class="receipts.get(ch.id).busy ? 'bg-muted' : receipts.get(ch.id).ok ? 'signal' : 'bg-rose-500/10 text-rose-800 dark:text-rose-300'">
          {{ receipts.get(ch.id).busy ? t('channelSending') : receipts.get(ch.id).ok ? t('channelSent') : receipts.get(ch.id).error || t('channelFailed') }}
        </p>
        <p v-else-if="ch.enabled && !checkChannelDraft(ch).valid" class="notice mx-3 mb-3">{{ checkChannelDraft(ch).error }}</p>
      </div>
      <div :id="'fields-' + ch.id" class="cf-collapse-grid" :data-open="expanded.has(ch.id)" :inert="!expanded.has(ch.id)">
        <div class="cf-collapse-inner">
          <NotificationChannelFields :channel="ch" :saved="saved?.find(item => item.id === ch.id && item.type === ch.type)?.config" @change="update(ch, { config: $event })" />
        </div>
      </div>
    </article>
    <DangerConfirmModal ref="confirm" />
  </div>
</template>

<style scoped>
.settings-page .channel-toggle[type="checkbox"] {
  appearance: none;
  width: 32px;
  height: 18px;
  border-radius: 999px;
  background: var(--input);
  padding: 2px;
}
.channel-toggle::before {
  content: "";
  display: block;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: white;
}
.settings-page .channel-toggle[type="checkbox"]:checked { background: var(--cf-ok-border); }
.channel-toggle:checked::before { transform: translateX(14px); }
@media (prefers-reduced-motion: no-preference) {
  .channel-toggle::before { transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1); }
}
</style>
