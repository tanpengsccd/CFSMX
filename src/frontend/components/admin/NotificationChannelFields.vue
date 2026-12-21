<script setup>
import { computed } from 'vue'
import SecretField from './SecretField.vue'
import { NOTIFICATION_CHANNEL_SECRET_FIELDS, NOTIFICATION_WEBHOOK_FORMATS,
  NOTIFICATION_WEBHOOK_METHODS } from '../../../shared/notificationChannels.js'
import { t } from './i18n.js'
import SegmentedControl from './SegmentedControl.vue'

const props = defineProps({ saved: Object, channel: { type: Object, required: true } })
const emit = defineEmits(['change'])
const config = computed(() => props.channel.config)
const recipients = computed(() => String(config.value.to || '').split(',').filter(Boolean))
const secret = key => NOTIFICATION_CHANNEL_SECRET_FIELDS[props.channel.type].includes(key)
const set = (key, value) => emit('change', { ...config.value, [key]: value })
const botPaths = {
  feishu: 'open.feishu.cn/open-apis/bot/v2/hook/…',
  dingtalk: 'oapi.dingtalk.com/robot/send?access_token=…',
  wecom: 'qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…'
}
const prefix = computed(() => botPaths[props.channel.type] ? 'https://' + botPaths[props.channel.type] : '')
const examples = {
  bot_token: '123456789:AAH…', chat_id: '-100…', url: 'https://example.com/push/…',
  host: 'smtp.example.com', port: '587', user: '…@example.com', from: '…@example.com', to: '…@example.com',
  send_key: 'SCT… / sctp… / scx-…', spt: 'SPT_…', server_url: 'https://push.example.com',
  app_token: 'A…', api_url: 'https://example.com/onebot', target_id: '123…',
  headers: '{"Content-Type":"application/json"}', body: '{"text":"{{notification}}"}'
}
const choices = computed(() => ({
  secure: [{ value: 'auto', label: t('channelAuto') }, { value: 'tls', label: 'TLS' }, { value: 'starttls', label: 'STARTTLS' }],
  target_type: [{ value: 'private', label: t('onePrivate') }, { value: 'group', label: t('oneGroup') }],
  method: NOTIFICATION_WEBHOOK_METHODS.map(value => ({ value, label: value })),
  format: NOTIFICATION_WEBHOOK_FORMATS.map(value => ({ value, label: value.toUpperCase() }))
}))
const labels = { method: 'settingsWebhookMethod', format: 'settingsWebhookFormat', headers: 'settingsWebhookHeaders', body: 'settingsWebhookBody' }
function commitRecipients(event) {
  const input = event.target
  const values = input.value.split(/[\s,;，；]+/).filter(Boolean)
  if (values.length) set('to', [...new Set([...recipients.value, ...values])].join(','))
  input.value = ''
}
function recipientKey(event) {
  if (event.isComposing) return
  if (['Enter', ',', ';', ' ', '，', '；'].includes(event.key)) {
    event.preventDefault()
    commitRecipients(event)
  } else if (event.key === 'Backspace' && !event.target.value) set('to', recipients.value.slice(0, -1).join(','))
}
</script>

<template>
  <div class="space-y-3 border-t border-border p-3 sm:p-4">
    <p class="leading-5 text-muted-foreground">{{ t('guide_' + channel.type) }} {{ prefix }}</p>
    <div v-for="(_, key) in config" :key="key" class="min-w-0 space-y-1">
      <div class="flex items-center gap-1">
        <label :id="channel.id + '-' + key + '-label'" :for="channel.id + '-' + key">{{ t(labels[key] || 'field_' + key) }}</label>
      </div>
      <SegmentedControl v-if="choices[key]" :model-value="config[key]" :options="choices[key]"
        :aria-labelledby="channel.id + '-' + key + '-label'" @update:model-value="set(key, $event)" />
      <div v-else-if="key === 'to'" class="flex flex-wrap items-center gap-2 rounded-lg border border-input bg-background p-2">
        <button v-for="address in recipients" :key="address" type="button" class="rounded-md bg-muted px-2 py-1 wrap-anywhere"
          @click="set('to', recipients.filter(item => item !== address).join(','))">{{ address }} ×</button>
        <input :id="channel.id + '-' + key" class="min-h-8 min-w-0 flex-1 basis-40 font-mono" :placeholder="examples.to"
          @blur="commitRecipients" @keydown="recipientKey" @input="!$event.isComposing && /[,;，；\s]/.test($event.target.value) && commitRecipients($event)">
      </div>
      <SecretField v-else-if="secret(key)" :id="channel.id + '-' + key" :model-value="config[key]"
        :saved="saved?.[key]" :multiline="key === 'headers'" :maxlength="key === 'headers' ? 4000 : undefined"
        :placeholder="key === 'webhook_url' ? prefix : examples[key] || t('hint_' + key)" @update:model-value="set(key, $event)" />
      <textarea v-else-if="key === 'body'" :id="channel.id + '-' + key" :value="config[key]" rows="5" maxlength="8000"
        :placeholder="examples[key]" class="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono"
        @input="set(key, $event.target.value)" />
      <input v-else :id="channel.id + '-' + key" :value="config[key]" :type="key === 'port' ? 'number' : 'text'"
        autocomplete="off" :placeholder="examples[key] || t('hint_' + key)" class="setting-input"
        @input="set(key, key === 'port' && $event.target.value ? Number($event.target.value) : $event.target.value)">
      <p v-if="channel.type === 'webhook' && key === 'body'" class="hint">{{ t('helpWebhook') }}</p>
      <p v-else-if="secret(key)" class="hint">{{ t('secretHint') }}</p>
    </div>
  </div>
</template>
