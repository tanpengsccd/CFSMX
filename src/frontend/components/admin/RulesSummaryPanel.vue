<script setup>
import { Icon } from '@iconify/vue'
import CollapsibleSection from './CollapsibleSection.vue'
import StitchCheckbox from './StitchCheckbox.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { adminPost, copyTextToClipboard } from '../../utils/adminApi.js'
import { currentLang, t } from './i18n.js'
import DangerConfirmModal from './DangerConfirmModal.vue'
import { parseOverride } from './wafOverride.js'
const props = defineProps({ apiIndex: Number, dirty: Boolean, report: Object })
const zh = computed(() => currentLang.value === 'zh')
const modal = ref(),
  busy = ref(false),
  result = ref(),
  history = ref([]),
  backupFile = ref(),
  text = ref(''),
  confirmed = ref(false),
  message = ref(''),
  restore = ref(),
  reviewed = ref(false),
  ai = ref(),
  prompt = ref('')
const override = computed(() => parseOverride(text.value))
const zones = computed(() => (result.value ? [result.value, ...(result.value.visitorZones || [])] : []))
const preflightReady = computed(() => reviewed.value && zones.value.length > 0 && zones.value.every(z =>
  z.success && z.zoneName && z.preflight?.zone && z.preflight?.custom && z.preflight?.rate
))
const canRemove = computed(() => preflightReady.value && !restore.value && !text.value)
const canApply = computed(() => preflightReady.value && zones.value.every(z =>
  z.slotStatus && !z.slotStatus.overflow && z.custom?.diff && z.rate?.diff
))
let revision = 0
function reset() {
  revision++
  reviewed.value = confirmed.value = false
  restore.value = result.value = null
}
watch(text, reset)
watch([() => props.dirty, () => props.report], () => {
  reset()
  prompt.value = ''
  history.value = []
})
function download(b) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([JSON.stringify(b.snapshot, null, 2)], { type: 'application/json' }))
  link.download = b.filename || 'waf-backup.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
async function run(action, args = {}) {
  if (busy.value) return
  if (props.dirty) {
    message.value = t('need_save')
    return
  }
  const version = revision
  const write = ['cf_waf_apply', 'cf_waf_remove', 'cf_waf_restore'].includes(action) && !args.dryRun
  if (write) {
    if (action === 'cf_waf_remove' ? !canRemove.value : !canApply.value) return
    if (action === 'cf_waf_apply' && text.value && !confirmed.value) return
    if (
      !(await modal.value.confirm(
        t(action),
        zones.value.map((z) => z.zoneName).join(', '),
        zh.value
          ? '将修改线上规则。全量替换可能移除非托管规则，请核对 Diff。'
          : 'Review the diff. Full replacement can remove unmanaged rules.',
        action === 'cf_waf_apply' && !text.value ? '' : 'CONFIRM',
        '',
        action === 'cf_waf_apply' && !text.value ? { undoable: false } : {}
      )) ||
      version !== revision
    )
      return
  }
  busy.value = true
  message.value = ''
  try {
    const res = await adminPost({ action, ...args }, props.apiIndex, { timeoutMs: 60000 })
    const data = res.data || res.cloudflareResult || { error: res.error, message: res.message }
    const backups = [data, ...(data.visitorZones || [])].map((z) => z.backup).filter((b) => b?.snapshot)
    backups.forEach(download)
    if (version !== revision) return
    message.value = [
      !data.success && (data.error || res.error),
      data.message,
      data.auditWarning,
      data.details && JSON.stringify(data.details),
      ...(data.warnings || []),
      ...(data.written || []),
      backups.length ? (zh.value ? '已发起下载备份' : 'Backup downloads started') + ' × ' + backups.length : ''
    ]
      .filter(part => part && String(part).trim())
      .join(' · ')
    if (action === 'cf_waf_backup_list') history.value = data.backups || []
    else if (action !== 'cf_waf_backup_download') {
      reset()
      result.value = data
      if (args.dryRun) restore.value = args
      reviewed.value = !write && data.success
      if (!args.customRulesOverride) prompt.value = data.aiMergePrompt || ''
      if (data.slotStatus?.overflow && ai.value) ai.value.expand()
      if (write) history.value = []
    }
  } finally {
    busy.value = false
  }
}
async function previewSaved() {
  text.value = ''
  await nextTick()
  return run('cf_waf_preview')
}
async function upload(e) {
  const file = e.target.files[0]
  if (!file) return
  e.target.value = ''
  try {
    await run('cf_waf_restore', { dryRun: true, backupJson: JSON.parse(await file.text()) })
  } catch {
    message.value = 'Invalid JSON'
  }
}
async function copy() {
  message.value = (await copyTextToClipboard(prompt.value)) ? t('copiedBtn') : 'Copy failed'
}
</script>
<template>
  <CollapsibleSection id="sec_edge" icon="tabler:wall" default-open :title="zh ? '各侧规则汇总与备份恢复' : 'Rules, backups & restore'"
    :badge="result ? 'WAF · ' + zones.reduce((sum, z) => sum + (z.rules?.custom?.length || 0) + (z.rules?.rate?.length || 0), 0) : (zh ? 'WAF · 待预览' : 'WAF · Preview pending')">
    <p class="hint">
      {{
        zh
          ? '免费套餐每个主域名最多 5 条自定义防火墙规则。按已保存配置预览，写入前将原规则备份到数据库并下载各区域的 JSON，可从历史备份恢复。'
          : 'Free zones allow 5 custom firewall rules each. Preview saved settings. Before writing, we save existing rules in the database and download JSON per zone for restore.'
      }}
    </p>
    <p v-if="message || busy" class="notice" role="status">{{ busy ? t('loading') : message }}</p>
    <fieldset :disabled="busy" class="min-w-0 space-y-3">
      <div class="flex flex-wrap gap-2">
        <button type="button" class="action" @click="previewSaved">
          {{ zh ? '读取各 Zone 并预览' : 'Preview zones' }}
        </button>
        <button type="button" v-if="canRemove" class="action" @click="run('cf_waf_remove')">{{ t('removeEdge') }}</button>
      </div>
      <div v-for="(z, i) in zones" :key="i" class="space-y-2">
        <strong
          >{{ z.zoneName }} {{ z.error }} {{ z.slotStatus?.overflow ? (zh ? '槽位不足' : 'Overflow') : '' }}
          {{ z.warnings?.join(' · ') }}</strong
        >
        <pre v-if="i && z.aiMergePrompt">{{ z.aiMergePrompt }}</pre>
        <div class="flex flex-wrap gap-2">
          <span
            v-for="chip in [
              'WAF Custom ' + (z.slotStatus?.used ?? '—') + (z.slotStatus?.limit == null ? (zh ? ' · 由目标区域校验' : ' · Validated by zone') : '/' + z.slotStatus.limit),
              'Rate Limiting ' +
                (z.rate?.diff ? (z.fullZoneOverride ? 0 : z.rate.count) + z.rate.diff.after.length : '—') +
                (restore ? '' : '/1'),
              'Transform ' + (z.staticRules?.length ? 1 : 0),
              'Cache ' + (z.staticRules?.length ? 3 : 0)
            ]"
            :key="chip"
            class="rounded-md bg-muted p-2"
            >{{ chip }}</span
          >
        </div>
        <p v-if="z.compressionApplied || z.slotStatus?.compressed" class="notice">
          {{ zh ? '项目拦截规则已压缩为 1 条' : 'Project blocks compressed into one rule' }}
        </p>
        <CollapsibleSection :id="'preview-' + i" icon="tabler:git-compare" :key="String(!!restore || !!z.fullZoneOverride)" :default-open="!!restore || !!z.fullZoneOverride" :title="zh ? '预览规则与 Diff' : 'Preview & diff'">
          <p
            v-for="rule in [...(z.rules?.custom || []), ...(z.rules?.rate || []), ...(z.staticRules || [])]"
            :key="rule.ref"
          >
            {{ rule.side || 'R2' }} · {{ rule.ref }} · {{ rule.expression }}
          </p>
          <div v-for="phase in ['custom', 'rate']" :key="phase">
            <p v-for="r in z[phase]?.summary" :key="r.ref">
              {{ zh ? '保留' : 'Keep' }} · {{ r.description || r.ref }}
            </p>
            <div class="grid gap-2 md:grid-cols-2">
              <div v-for="stage in ['before', 'after']" :key="stage">
                <b>{{ phase }} · {{ stage }}</b>
                <pre>{{ JSON.stringify(z[phase]?.diff?.[stage], null, 2) }}</pre>
              </div>
            </div>
          </div>
        </CollapsibleSection>
        <CollapsibleSection :id="'final-' + i" icon="tabler:file-check" :title="zh ? '合并后最终规则集' : 'Final rules'">
          <p v-for="r in [...(z.custom?.summary || []), ...(z.rate?.summary || [])]" :key="r.ref">
            {{ zh ? '保留' : 'Keep' }} · {{ r.description || r.ref }}
          </p>
          <pre
            v-for="r in [...(z.mergedRules || []), ...(z.rate?.diff?.after || []), ...(z.staticRules || [])]"
            :key="r.ref"
            >{{ r.ref }} · {{ r.charCount ?? r.expression.length }} / 4096
{{ r.expression }}</pre
          >
        </CollapsibleSection>
      </div>
      <CollapsibleSection ref="ai" id="waf_manual" icon="tabler:sparkles" :title="'AI · ' + (zh ? '主 Zone 全量合并' : 'Replace primary zone rules')">
        <p class="hint">
          {{
            zh
              ? '超限时提供提示词。含敏感域名与路径，不会自动外发。'
              : 'Prompts appear on overflow. Sensitive hosts and paths are never sent automatically.'
          }}
        </p>
        <pre v-if="prompt">{{ prompt }}</pre>
        <button type="button" v-if="prompt" class="action" @click="copy">{{ zh ? '复制提示词' : 'Copy prompt' }}</button>
        <textarea
          v-model.trim="text"
          aria-label="Custom rules JSON"
          class="setting-input min-h-32"
          rows="5"
          placeholder="JSON · 1–5 rules"
        />
        <p v-if="text && !override" role="alert">{{ zh ? '规则格式有误，请检查 JSON 和以下字段' : 'Check the JSON format and these fields' }} · ref / description / expression / action</p>
        <button type="button"
          v-if="override"
          class="action"
          @click="run('cf_waf_preview', { customRulesOverride: override })"
        >
          {{ zh ? '预检完整 Diff' : 'Preview full diff' }}
        </button>
      </CollapsibleSection>
      <CollapsibleSection id="waf_backups" icon="tabler:history" :title="zh ? '历史 WAF 备份与一键恢复' : 'WAF backup history & restore'">
        <div class="flex flex-wrap gap-2">
          <button type="button" class="action" @click="run('cf_waf_backup_list')">
            {{ zh ? '读取历史快照' : 'Load backups' }}
          </button>
          <button type="button" class="action" @click="backupFile.click()">
            {{ zh ? '上传本地 JSON 恢复' : 'Upload backup JSON' }}
          </button>
          <input ref="backupFile" type="file" accept=".json" hidden @change="upload" />
        </div>
        <div v-for="b in history" :key="b.id" class="flex flex-wrap items-center gap-2">
          {{ b.zoneName }} · {{ new Date(b.createdAt).toLocaleString() }}
          <button type="button" class="action" @click="run('cf_waf_backup_download', { backupId: b.id })">
            <Icon aria-hidden="true" icon="tabler:download" width="14" class="shrink-0" /> JSON
          </button>
          <button type="button" class="action" @click="run('cf_waf_restore', { backupId: b.id, dryRun: true })">
            {{ zh ? '预览并恢复' : 'Preview restore' }}
          </button>
        </div>
      </CollapsibleSection>
      <template v-if="canApply">
        <button type="button" v-if="restore" class="action" @click="run('cf_waf_restore', { ...restore, dryRun: false })">
          {{ zh ? '恢复完整快照' : 'Restore snapshot' }}
        </button>
        <div v-else class="flex flex-wrap gap-2">
          <label v-if="text"
            ><StitchCheckbox v-model="confirmed" />
            {{ zh ? '确认覆盖主 Zone 全部自定义规则' : 'Replace all custom rules in the primary zone' }}</label
          >
          <button type="button"
            v-if="!text || confirmed"
            class="action"
            @click="
              run('cf_waf_apply', text ? { customRulesOverride: override, confirmFullOverride: true } : {})
            "
          >
            {{ t('syncEdge') }}
          </button>
        </div></template
      >
    </fieldset>
    <DangerConfirmModal ref="modal" />
  </CollapsibleSection>
</template>
<style scoped>
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 18rem;
  overflow: auto;
  background: var(--muted);
  padding: 0.75rem;
  margin-block: 0.5rem;
  border-radius: 0.5rem;
}
</style>
