<script setup>
import { Icon } from '@iconify/vue'
import { computed } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { currentLang, t } from './i18n.js'
import { generateReportPath, reportLock } from './securitySettings.js'
import CollapsibleSection from './CollapsibleSection.vue'
import LockedControlGuard from './LockedControlGuard.vue'
import FieldHelpTip from './FieldHelpTip.vue'
import { jumpToSetting } from './settingFocus.js'
import SurgeShield from './SurgeShield.vue'

const props = defineProps({ form: Object, baseline: Object, integrated: Boolean, isPublic: Boolean, panel: String, apiIndex: Number })
const ua = defineModel('ua', { type: String })
const reportChanged = computed(() => props.integrated && (ua.value !== props.baseline.ua ||
  Object.keys(props.form).some(key => key.startsWith('agent_') && props.form[key] !== props.baseline[key])))
const summary = computed(() => {
  const { agent_report_host: host, agent_report_path: path } = props.form
  if (host && path) return t('hostAndPath')
  if (host || path) return t(host ? 'privateHost' : 'dynamicPath')
  return t('defaultReport')
})
const zh = computed(() => currentLang.value === 'zh')
const switches = computed(() => [
  ['agent_report_host_block_web', zh.value ? '上报域拒绝网页访问' : 'Reject web traffic on the report host', zh.value ? 'Worker 对非上报请求返回空 404。Edge 同步后始终隔离静态资源。' : 'Worker returns an empty 404. Edge always isolates static files after sync.'],
  ['agent_allow_legacy_update', zh.value ? '迁移期保留 /update' : 'Keep /update during migration', zh.value ? '未配置动态路径时，默认入口始终有效。' : 'Always available when no custom path is set.'],
  ['agent_report_host_only', zh.value ? '仅允许独立域上报' : 'Accept reports on the private host only', t('hostOnlyCaution')],
  ['agent_ws_require_handshake_auth', zh.value ? '强制 WebSocket 握手认证' : 'Require WebSocket handshake authentication', zh.value ? '须先升级全部 Go 探针，确认支持 X-CFSM-Secret 或 Bearer 握手头，否则旧探针将断连。' : 'Upgrade all Go agents to send X-CFSM-Secret or Bearer headers first. Older agents will disconnect.']
])
const generate = () => {
  try {
    props.form.agent_report_path = generateReportPath()
  } catch {
    showAdminToast(zh.value ? '当前环境不支持安全随机数' : 'Secure randomness is unavailable', 'error')
  }
}
</script>

<template>
  <SurgeShield :form="form" :is-public="isPublic" :api-index="apiIndex" :panel="panel" />
  <CollapsibleSection id="sec_report" icon="tabler:route" :title="t('reportTitle')" :subtitle="t('reportSub')"
    :badge="summary" :tone="form.agent_report_host || form.agent_report_path ? 'on' : 'neutral'">
    <div class="grid gap-4 sm:grid-cols-2">
      <div>
        <label for="report-host">{{ t('reportHost') }}</label><FieldHelpTip :text="t('helpHost')" />
        <input id="report-host" data-setting-id="agent_report_host" class="setting-input" v-model.trim="form.agent_report_host" autocomplete="off" spellcheck="false" placeholder="ingest.example.com">
      </div>
      <div>
        <label for="report-path">{{ t('reportPath') }}</label><FieldHelpTip :text="t('helpPath')" />
        <input id="report-path" data-setting-id="agent_report_path" class="setting-input" v-model.trim="form.agent_report_path" autocomplete="off" spellcheck="false" placeholder="/update">
      </div>
    </div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="hint">{{ zh ? '留空时使用面板域名和 /update。路径区分大小写。' : 'Defaults to the panel and /update. Paths are case-sensitive.' }}</span>
        <button type="button" class="action" @click="generate">
          <Icon icon="tabler:dice" width="16" />{{ zh ? '一键生成 144 位高熵路径' : 'Generate 144-bit path' }}
        </button>
      </div>
    <div>
      <label for="agent-ua">{{ t('secCustomUa') }}</label><FieldHelpTip :text="t('helpUA')" />
      <input id="agent-ua" data-setting-id="ua" class="setting-input" v-model.trim="ua">
    </div>
    <div v-if="reportChanged" class="notice space-y-2">
      <p>{{ t('reportChanged') }}</p>
      <button type="button" class="action" @click="jumpToSetting('sec_edge', 'cloudflare')">{{ t('goEdge') }} ↗</button>
    </div>
    <div class="divide-y divide-border">
      <div v-for="[key, title, hint] in switches" :key="key" class="py-2">
        <div class="flex items-center gap-1">
          <strong>{{ title }}</strong><FieldHelpTip :text="t('help_' + key)" />
        </div>
        <LockedControlGuard :locked="Boolean(reportLock(key, form))" :reason="reportLock(key, form) ? t('need_' + reportLock(key, form)) : ''"
          :action-label="t(reportLock(key, form) === 'agent_report_path' ? 'goPath' : 'goHost')" :action="() => jumpToSetting(reportLock(key, form))">
          <label class="flex cursor-pointer items-center gap-3 py-1">
            <input v-model="form[key]" type="checkbox" :aria-label="title">
            <span :class="key === 'agent_ws_require_handshake_auth' ? 'text-rose-700 dark:text-rose-300' : 'hint'">{{ hint }}</span>
          </label>
        </LockedControlGuard>
      </div>
    </div>
    <CollapsibleSection id="report_guide" icon="tabler:list-check" :title="t('migrationTitle')" :subtitle="t('migrationSub')" badge="4">
        <ol class="mt-2 list-decimal space-y-1 pl-5">
          <li>{{ zh ? '选择已有通配证书覆盖的一级子域。使用 Cloudflare Proxied DNS + Workers Route，勿用 Custom Domain 单独签发证书。' : 'Choose a first-level subdomain covered by an existing wildcard. Use Proxied DNS + Workers Route. Avoid Custom Domain certificate issuance.' }}</li>
          <li>{{ zh ? '保存域名和新路径，保留 /update，暂不开启独立域独占和强制握手。建路后再预览、同步迁移期规则。' : 'Save the host and path. Keep /update, leave host-only and handshake enforcement off. Provision the route, preview and sync transitional rules.' }}</li>
          <li>{{ zh ? '逐台更新安装命令或上报地址，核对最后上报时间和连接协议。' : 'Migrate agents one by one. Check last reports and transport protocols.' }}</li>
          <li>{{ zh ? '全部稳定后仅允许独立域，关闭旧路径。确认握手兼容性，保存后重新预览并同步。' : 'Once stable, enable host-only and retire the old path. Verify handshake support, save, preview and sync again.' }}</li>
        </ol>
    </CollapsibleSection>
    <div class="flex flex-wrap gap-2">
      <button type="button" class="action" @click="jumpToSetting('cf_ingest_route', 'cloudflare')">{{ t('goRoute') }} ↗</button>
      <button type="button" class="action" @click="jumpToSetting('sec_edge', 'cloudflare')">{{ t('goEdge') }} ↗</button>
    </div>
  </CollapsibleSection>
</template>
