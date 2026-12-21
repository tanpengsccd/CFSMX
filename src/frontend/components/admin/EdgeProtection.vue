<script setup>
import SegmentedControl from './SegmentedControl.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { adminPost, copyTextToClipboard } from '../../utils/adminApi.js'
import { currentLang, t } from './i18n.js'
import { diffRules, isPanelHost } from './securitySettings.js'
import CollapsibleSection from './CollapsibleSection.vue'
import LockedControlGuard from './LockedControlGuard.vue'
import FieldHelpTip from './FieldHelpTip.vue'
import { jumpToSetting } from './settingFocus.js'
import DdnsDomainTagInput from './DdnsDomainTagInput.vue'
import DangerConfirmModal from './DangerConfirmModal.vue'

const props = defineProps({ form: Object, apiIndex: Number, panel: String, dirty: Boolean, saving: Boolean, wafGate: Object,
  routeGate: Object, waf: Object, zone: String, legacy: Boolean, checking: Boolean })
const zh = computed(() => currentLang.value === 'zh')
const result = ref(null)
const wafOpen = ref(false)
const action = ref('')
const busy = ref(false)
const script = ref('cf-server-monitor')
const phases = ['custom', 'rate']
const canApply = computed(() => action.value === 'cf_waf_preview' && result.value?.success === true &&
  !!result.value.zoneName && phases.every(key => Number.isInteger(result.value[key]?.count)) &&
  ['zone', ...phases].every(key => result.value.preflight?.[key] === true))
const count = computed(() => phases.reduce((n, phase) => n + (result.value?.[phase]?.count || 0), 0))
const target = computed(() => props.form.cf_waf_panel_hosts || props.panel)
const routeResult = computed(() => action.value === 'cf_ingest_route_provision')
const manual = computed(() => result.value?.manual || [
  `DNS · Proxied AAAA ${props.form.agent_report_host} → 100::`,
  `Workers Route · ${props.form.agent_report_host}/* → ${script.value}`
])
let disposed = false
onBeforeUnmount(() => { disposed = true })
let revision = 0
watch([() => props.dirty, () => props.checking, () => props.waf, script], () => {
  revision++
  result.value = null
  action.value = ''
})
const run = async (name, copyOnly = false) => {
  const version = revision
  const route = name === 'cf_ingest_route_provision'
  if (busy.value || props.saving || props.dirty || props.checking) return
  if (copyOnly ? name !== 'cf_waf_preview' : props.legacy || (route ? props.routeGate : props.wafGate).locked) return
  if (['cf_waf_apply', 'cf_waf_remove'].includes(name) && !canApply.value) return
  const scope = [...new Set([props.panel, result.value?.zoneName, target.value, props.zone].filter(Boolean))].join('\n')
  const payload = { action: name }
  if (name === 'cf_waf_apply') {
    const warning = zh.value ? '确认同步刚才预览的规则？请暂停其他控制台编辑。' : 'Sync the previewed rules? Pause other console edits first.'
    if (!await confirmDialog.value.confirm(t('syncEdge'), scope, warning)) return
  }
  if (name === 'cf_waf_remove') {
    const warning = zh.value ? '确认撤销此 Zone 内所有 cfsmx_ 托管规则？保留其他规则、DNS 和路由。' : 'Remove all cfsmx_ rules in this zone? Other rules, DNS and routes remain.'
    if (!await confirmDialog.value.confirm(t('removeEdge'), scope, warning, 'DELETE')) return
  }
  if (name === 'cf_ingest_route_provision') {
    if (!props.form.agent_report_host || !/^[a-zA-Z0-9_-]{1,63}$/.test(script.value)) {
      showAdminToast(zh.value ? '请先设置独立上报域和有效脚本名' : 'Set a private report host and valid script name first', 'error')
      return
    }
    if (!await confirmDialog.value.confirm(t('buildRoute'), props.form.agent_report_host + '/* → ' + script.value, t('helpRoute'))) return
    payload.script = script.value
  }
  if (disposed || version !== revision) return
  action.value = copyOnly ? 'copy' : name
  busy.value = true
  result.value = null
  try {
    const res = await adminPost(payload, props.apiIndex, { timeoutMs: 60000 })
    if (disposed || props.dirty || version !== revision) return
    result.value = res.data || { success: false, error: res.message || res.error || 'Invalid response' }
  } finally {
    busy.value = false
  }
}
const copy = async expression => {
  const ok = await copyTextToClipboard(expression)
  if (!disposed) showAdminToast(ok ? (zh.value ? '已复制表达式' : 'Expression copied') : (zh.value ? '复制失败' : 'Copy failed'), ok ? 'success' : 'error')
}

const draft = defineModel('draft', { type: String })
const tags = ref(null)
const confirmDialog = ref(null)
const lock = computed(() => props.dirty ? t('need_save') : props.legacy ? t('legacyHint') : props.checking ? t('checking') : '')
const wafChips = computed(() => {
  const chips = [...props.wafGate.depChips]
  if (props.waf?.ok) {
    chips.push({ label: t('preserve', { n: props.waf.preservedCustomCount || 0 }), ok: true })
    if (props.waf.rateLimitOccupiedByOther) chips.push({ label: t('occupied'), tone: 'warning' })
  }
  return chips
})
defineExpose({ commitDraft: () => tags.value.commitDraft() })
</script>

<template>
  <CollapsibleSection id="cf_ingest_route" v-bind="routeGate" icon="tabler:route" :title="t('routeTitle')" :subtitle="t('routeSub')"
    :badge="form.agent_report_host || t('noHost')" :tone="lock || routeGate.locked ? 'warning' : 'neutral'">
    <template v-if="!form.agent_report_host && routeGate.lockActionLabel !== t('resolve_host')" #unlock>
      <button type="button" class="action" @click="jumpToSetting('agent_report_host', 'security')">{{ t('resolve_host') }} ↗</button>
    </template>
    <div>{{ t('reportHost') }} · <strong>{{ form.agent_report_host || '—' }}</strong>
      <button v-if="form.agent_report_host" type="button" class="action ml-2" @click="jumpToSetting('agent_report_host', 'security')">{{ t('goHost') }} ↗</button>
    </div>
    <label class="block">{{ t('workerScript') }}<input v-model.trim="script" class="setting-input" :disabled="busy" maxlength="63" autocomplete="off"></label>
    <div class="flex items-start gap-2">
      <LockedControlGuard :locked="!!lock" :reason="lock" :block="false">
        <button type="button" class="action" :disabled="busy" @click="run('cf_ingest_route_provision')">{{ t('buildRoute') }}</button>
      </LockedControlGuard>
      <FieldHelpTip :text="t('helpRoute')" />
    </div>
    <p v-if="busy && routeResult" role="status">{{ t('loading') }}</p>
    <div v-if="result && routeResult" class="space-y-3 border-t border-border pt-4 wrap-anywhere" aria-live="polite">
      <p :class="result.success ? 'signal' : 'notice'">
        {{ result.zoneName || panel }} · {{ result.success ? (zh ? '已完成' : 'Complete') : result.error }}
        {{ result.message }} {{ result.permission }}
      </p>
        <p>DNS · {{ result.dns || '—' }}　Workers Route · {{ result.route || '—' }}</p>
        <ol v-if="!result.success" class="guide list-inside list-decimal">
          <li v-for="step in manual" :key="step">{{ step }}</li>
        </ol>
    </div>
  </CollapsibleSection>
  <CollapsibleSection id="sec_edge" v-model:open="wafOpen" v-bind="wafGate" :dep-chips="wafChips" icon="tabler:shield-lock" :title="t('edgeTitle')" :subtitle="t('edgeSub')"
    :tone="lock || wafGate.locked ? 'warning' : 'neutral'" :badge="form.cf_waf_rate_limit_enabled ? t('rateBadge', { n: form.cf_waf_rate_limit_10s }) : t('rateOff')">
    <div data-setting-id="cf_waf_panel_hosts">
      {{ t('protectedHosts') }}<FieldHelpTip :text="t('helpHosts')" />
      <DdnsDomainTagInput ref="tags" v-model="form.cf_waf_panel_hosts" :placeholder="panel" :label="t('protectedHosts')" :validate="isPanelHost"
        v-model:draft="draft" :hint="t('wafHostHint')" />
    </div>
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <label class="inline-flex items-center gap-2"><input type="checkbox" v-model="form.cf_waf_rate_limit_enabled">{{ t('rateLimit') }}</label>
        <FieldHelpTip :text="t('helpLimit')" />
      </div>
      <div class="flex max-w-full flex-wrap items-center gap-1">
        <span>{{ t('perIP') }}</span><FieldHelpTip :text="t('helpThreshold')" />
        <LockedControlGuard :block="false" :locked="!form.cf_waf_rate_limit_enabled" :reason="t('needRateLimit')">
          <SegmentedControl data-setting-id="cf_waf_rate_limit_10s" v-model="form.cf_waf_rate_limit_10s" :aria-label="t('perIP')"
            :options="[{ value: '30', label: t('strict') + ' 30' }, { value: '60', label: t('standard') + ' 60' }, { value: '120', label: t('relaxed') + ' 120' }]" />
          <span v-if="!['30','60','120'].includes(form.cf_waf_rate_limit_10s)">{{ t('customized') }} · {{ form.cf_waf_rate_limit_10s }}</span>
        </LockedControlGuard>
      </div>
    </div>
    <p class="hint">{{ t('edgeHint') }}</p>
    <LockedControlGuard :locked="!!lock" :reason="lock">
      <div class="flex flex-wrap items-start gap-2">
        <button type="button" class="action" :disabled="busy" @click="run('cf_waf_preview')">{{ t('previewEdge') }}</button>
        <div class="flex items-center">
          <LockedControlGuard :block="false" :locked="!lock && !canApply" :reason="t('needPreview')">
            <button type="button" class="action" :disabled="busy" @click="run('cf_waf_apply')">{{ t('syncEdge') }}</button>
          </LockedControlGuard>
          <FieldHelpTip :text="t('helpSync')" />
        </div>
        <div class="flex items-center">
          <LockedControlGuard :block="false" :locked="!lock && !canApply" :reason="t('needPreview')">
            <button type="button" class="action text-rose-700 dark:text-rose-300" :disabled="busy" @click="run('cf_waf_remove')">{{ t('removeEdge') }}</button>
          </LockedControlGuard>
          <FieldHelpTip :text="t('helpRemove')" />
        </div>
      </div>
    </LockedControlGuard>
    <p v-if="busy && !routeResult" role="status" class="hint">{{ zh ? '正在请求 Cloudflare…' : 'Contacting Cloudflare…' }}</p>
    <div v-if="result && !routeResult" class="space-y-3 border-t border-border pt-4 wrap-anywhere" aria-live="polite">
      <p :class="result.success ? 'signal' : 'notice'">
        {{ result.zoneName || panel }} · {{ result.success ? (zh ? '已完成' : 'Complete') : result.error }}
        {{ result.message }} {{ result.permission }}
      </p>
        <div v-if="result.preflight" class="flex flex-wrap gap-2">
          <span v-for="item in ['zone', ...phases]" :key="item" class="rounded-md bg-muted px-2 py-1">
            {{ item }} · {{ result.preflight[item] ? (zh ? '读取成功' : 'Read OK') : (zh ? '未确认' : 'Unknown') }}
          </span>
          <span class="hint self-center">{{ zh ? '写权限未验证' : 'Write access unverified' }}</span>
        </div>
        <p v-if="result.custom && result.rate" class="signal">
          {{ zh ? `将原样保留 ${count} 条同 Zone 其他域名规则` : `Preserving ${count} other rules in this zone` }}
        </p>
        <p v-if="action !== 'cf_waf_preview'">{{ zh ? '已写入阶段' : 'Written phases' }} · {{ result.written?.join(', ') || '—' }}
          <span v-if="result.mitigationTimeout"> · {{ zh ? '缓解时长' : 'Mitigation' }} {{ result.mitigationTimeout }}s</span>
        </p>
        <p v-if="result.conflict" class="notice">
          {{ result.conflict.phase }} · {{ zh ? '槽位不足，已用 / 剩余 / 所需' : 'Insufficient slots, used / free / required' }}
          {{ result.conflict.used }} / {{ result.conflict.remaining }} / {{ result.conflict.required }}
        </p>
        <p v-if="result.rateLimitSkipped" class="notice">{{ zh ? '已有其他规则，跳过限流阶段' : 'Another rule occupies the rate limit slot' }}</p>
        <p v-for="warning in result.warnings" :key="warning" class="notice">{{ warning }}</p>
        <template v-for="phase in phases" :key="phase">
          <details v-if="result[phase]" class="guide">
            <summary>{{ phase }} · Diff · {{ zh ? '保留' : 'Preserve' }} {{ result[phase].count }}</summary>
            <p v-for="(rule, idx) in result[phase].summary" :key="rule.ref || idx" class="hint">{{ rule.description || rule.ref }} · {{ rule.action }}</p>
            <div v-for="row in diffRules(result[phase].diff)" :key="row.ref" class="mt-3 space-y-1">
              <strong>{{ row.ref }}</strong>
              <div v-for="side in ['before', 'after']" :key="side" class="rounded-md bg-card p-2">
                <span class="font-semibold" :class="side === 'before' ? 'text-muted-foreground' : 'text-emerald-700 dark:text-emerald-300'">{{ side }}</span>
                <pre class="max-h-48 overflow-y-auto font-mono text-xs whitespace-pre-wrap break-all">{{ row[side] ? JSON.stringify(row[side], null, 2) : '—' }}</pre>
              </div>
            </div>
          </details>
        </template>
    </div>
  </CollapsibleSection>
  <CollapsibleSection id="waf_manual" :title="t('manualWaf')" :subtitle="t('edgeHint')">
      <LockedControlGuard :locked="dirty || checking" :reason="t(checking ? 'checking' : 'need_save')" :block="false">
        <button type="button" class="action" :disabled="busy" @click="run('cf_waf_preview', true)">{{ t('previewEdge') }}</button>
      </LockedControlGuard>
  <div v-if="action === 'copy' || (wafOpen && result?.rules)" class="space-y-2 text-xs" aria-live="polite">
    <template v-if="action === 'copy'">
      <p v-if="busy">{{ t('loading') }}</p>
      <p v-else-if="result" class="notice">{{ t('edgeHint') }} {{ result.message || result.error }} {{ result.warnings?.join(' · ') }}</p>
    </template>
    <template v-for="phase in phases" :key="phase">
          <div v-for="rule in result?.rules?.[phase]" :key="rule.ref" class="rounded-lg border border-border p-3">
            <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
              <strong>{{ phase }} · {{ rule.ref }}</strong>
              <button type="button" class="action" @click="copy(rule.expression)">{{ zh ? '复制表达式' : 'Copy expression' }}</button>
            </div>
            <pre class="max-h-28 select-all overflow-y-auto font-mono text-xs whitespace-pre-wrap break-all">{{ rule.expression }}</pre>
          </div>
    </template>
  </div>
  </CollapsibleSection>
  <DangerConfirmModal ref="confirmDialog" />
</template>
