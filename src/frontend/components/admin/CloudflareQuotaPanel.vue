<script setup>
import { Icon } from '@iconify/vue'
import CollapsibleSection from './CollapsibleSection.vue'
import { computed } from 'vue'
import { estimateQuota, quotaAnomaly, quotaNoiseFloor } from '../../../shared/quotaEstimator.js'
import { currentLang, t } from './i18n.js'
const props = defineProps({ draft: Object, usage: Object, counts: Object, busy: Boolean })
defineEmits(['refresh', 'upgrade'])
const warnings = computed(() => {
  const messages = new Map()
  for (const issue of props.usage?.issues || []) {
    if (!messages.has(issue.code)) messages.set(issue.code, issue)
  }
  return [...messages.values()]
})
const zh = computed(() => currentLang.value === 'zh')
const estimate = computed(() => {
  const u = props.usage || props.counts
  return u
    ? estimateQuota(
        { ...props.draft, dailyReports: u.dailyReports, dbBytes: u.d1Storage?.dbBytes },
        u.actualServerCount,
        u.publicServerCount
      )
    : null
})
const format = (n) => (Number.isFinite(n) ? n.toLocaleString() : '—')
const metrics = {
  workersRequests: ['Workers 请求', 'Workers requests'],
  rowsRead: ['D1 行读取', 'D1 rows read'],
  rowsWritten: ['D1 行写入', 'D1 rows written'],
  d1Bytes: ['D1 存储', 'D1 storage'],
  durableObjectsRequests: ['Durable Objects 请求', 'Durable Objects requests'],
  durableObjectsDuration: ['Durable Objects 运行时长', 'Durable Objects duration'],
  classA: ['R2 A 类写入', 'R2 Class A writes'],
  classB: ['R2 B 类读取', 'R2 Class B reads'],
  r2Bytes: ['R2 存储', 'R2 storage']
}
const metricName = key => Object.hasOwn(metrics, key)
  ? metrics[key][zh.value ? 0 : 1]
  : zh.value ? '资源用量' : 'Resource usage'
const period = computed(() => {
  const e = estimate.value
  return e?.workersRequests ? Math.round(e.actualServerCount * 86400 / e.workersRequests) + ' s' : '—'
})
const limits = estimateQuota({}).limits
const percent = (ratio) => (ratio * 100).toFixed(1) + '%'
const width = (ratio) => ({ width: Math.min(100, Math.max(0, ratio * 100)) + '%' })
function value(n, key) {
  if (!Number.isFinite(n)) return '—'
  if (key?.endsWith('Bytes')) return (n / 1048576).toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' MiB'
  if (key === 'durableObjectsDuration') return format(n) + ' GB-s'
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'K'
  return format(n)
}
const rows = computed(() => {
  const u = props.usage
  const d = u?.today
  const r = u?.r2
  const workers = u?.workers?.requests ?? d?.workersRequests
  const project = u?.workersProject
  const daily = zh.value ? 'UTC 今日 · 账号' : 'Today UTC · Account'
  const monthly = zh.value ? '本月累计 · 账号' : 'MTD · Account'
  const items = [
    ['workersRequests', daily, workers],
    ['rowsRead', daily, d?.rowsRead],
    ['rowsWritten', daily, d?.rowsWritten],
    ['durableObjectsRequests', daily, d?.durableObjectsRequests],
    ['durableObjectsDuration', daily, d?.durableObjectsDuration],
    ['d1Bytes', zh.value ? '实时 · 本项目库' : 'Live · Project DB', u?.d1Storage?.dbBytes],
    ['classA', monthly, r?.classA, r?.bucket?.classA],
    ['classB', monthly, r?.classB, r?.bucket?.classB],
    ['r2Bytes', zh.value ? '实时 · 账号' : 'Live · Account', r?.storageBytes, r?.bucket?.storageBytes]
  ]
  return items.map(([key, scope, actual, bucket]) => {
    const limit = limits[key]
    const expected = estimate.value?.[key]
    const checked = Number.isFinite(actual)
    const ratio = checked ? actual / limit : 0
    const measured = key === 'workersRequests' ? project?.requests ?? actual : actual
    // Workers 的估算仅对应本项目。即使项目用量很低，账号整体仍可能触及配额。
    const accountAlert = measured !== actual && quotaAnomaly(key, actual, undefined, limit)
    const anomaly = accountAlert || quotaAnomaly(key, measured, expected, limit)
    const critical = anomaly?.level === 'critical'
    const warning = anomaly?.level === 'warning'
    const used = (zh.value ? '实用 ' : 'Used ') + (checked ? value(actual, key) : zh.value ? '未查' : 'Unchecked')
    const forecast = (zh.value ? '预估 ' : 'Est. ') + value(expected, key)
    const cap = '/ ' + value(limit, key) + (checked ? ' (' + percent(ratio) + ')' : '')
    let detail = ''
    if (key === 'workersRequests' && Number.isFinite(project?.requests)) {
      const script = project.scriptName ? ' (' + project.scriptName + ')' : ''
      const share = workers ? percent(project.requests / workers) : '—'
      detail = zh.value
        ? `本项目${script}：${format(project.requests)} 次（占账号 ${share}）`
        : `Project${script} · ${format(project.requests)} requests (${share} of account)`
    } else if (Number.isFinite(bucket)) {
      detail = (zh.value ? '本桶 ' : 'Bucket ') + value(bucket, key)
    }
    return {
      key, scope, checked, critical, warning, anomaly, detail, name: metricName(key),
      labels: expected == null ? [used, cap, forecast] : [used, '· ' + forecast, cap],
      fill: { ...width(ratio), minWidth: ratio > 0 ? '4px' : 0 },
      baseline: expected > 0 ? width(expected / limit) : null
    }
  })
})
const anomalies = computed(() => [
  ...rows.value.map(row => row.anomaly).filter(Boolean),
  ...(props.usage?.anomalies || []).filter(item => !Object.hasOwn(metrics, item.key))
])
</script>
<template>
  <CollapsibleSection id="cf_quota_test" icon="tabler:gauge" compact-badge default-open :title="zh ? '额度预估与实查' : 'Quota & usage'"
    :badge="estimate ? estimate.actualServerCount + (zh ? ' 台节点' : ' nodes') : '—'">
    <template #actions>
      <button type="button" class="action" :aria-busy="busy" @click="!busy && $emit('refresh')">
        {{ busy ? t('loading') : zh ? '刷新实查' : 'Refresh usage' }}
      </button>
    </template>
    <div class="text-xs leading-relaxed text-muted-foreground">
      <p v-if="estimate">{{ zh
        ? `${estimate.actualServerCount} 台节点 · 公开 ${estimate.publicServerCount} 台 · 等效上报周期 ${period}`
        : `${estimate.actualServerCount} nodes · ${estimate.publicServerCount} public · Effective report interval ${period}` }}</p>
      <p>{{ zh ? '按本项目配置预估，D1 含十年按日归档。账号实查包含其他项目，Cloudflare 统计可能延迟。'
        : 'Project estimates include 10 years of daily D1 archives. Account totals include other projects. Cloudflare data may lag.' }}</p>
    </div>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
      <span class="flex items-center gap-2"><i class="h-2 w-7 rounded-full bg-emerald-500 dark:bg-emerald-400"></i>{{ zh ? '实际用量' : 'Actual usage' }}</span>
      <span class="flex items-center gap-2"><i class="quota-dash h-2 w-7 rounded-full"></i>{{ zh ? '按当前配置预估' : 'Current estimate' }}</span>
    </div>
    <p v-for="a in anomalies" :key="a.key" role="status" class="flex items-center gap-2 rounded-lg px-3 py-2 text-xs"
      :class="a.level === 'critical' ? 'bg-rose-50 text-rose-800 dark:bg-rose-950 dark:text-rose-200' : 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200'">
      <Icon aria-hidden="true" icon="tabler:alert-triangle" width="15" class="shrink-0" />
      <span>{{ metricName(a.key) }} · {{ a.reason === 'above_estimate' ? (zh ? '超过预估两倍且高于 ' : 'Above 2× estimate and over ') + value(quotaNoiseFloor(a.key), a.key) : percent(a.ratio) }}
      · {{ value(a.used, a.key) }} / {{ value(a.limit, a.key) }}</span>
    </p>
    <div v-for="issue in warnings" :key="issue.code" class="notice flex flex-wrap items-center justify-between gap-2 text-xs" role="status">
      <span>{{ zh ? issue.zh : issue.en }}</span>
      <button v-if="issue.code === 'denied'" type="button" class="action" @click="$emit('upgrade')">
        {{ zh ? '补充权限' : 'Update permissions' }}
      </button>
    </div>
    <ul class="grid grid-cols-1 gap-3 text-xs tabular-nums lg:grid-cols-2">
      <li v-for="row in rows" :key="row.key" class="min-w-0 space-y-2 rounded-xl border border-border bg-card p-3">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <strong class="text-sm">{{ row.name }}</strong>
          <span class="rounded-full bg-muted px-2 py-0.5 text-muted-foreground">{{ row.scope }}</span>
          <b v-if="row.critical" class="ml-auto rounded-md bg-rose-500/12 px-2 py-0.5 text-rose-800 dark:text-rose-200">{{ zh ? '高危' : 'Critical' }}</b>
          <b v-else-if="row.warning" class="ml-auto rounded-md bg-amber-500/12 px-2 py-0.5 text-amber-800 dark:text-amber-200">{{ zh ? '预警' : 'Warning' }}</b>
        </div>
        <div class="flex flex-wrap gap-x-1 gap-y-1 text-muted-foreground">
          <span v-for="(label, i) in row.labels" :key="i" class="whitespace-nowrap first:font-semibold first:text-foreground">{{ label }}</span>
        </div>
        <div role="img" :aria-label="[row.name, row.scope, ...row.labels].join(' ')"
          class="relative h-3 w-full overflow-hidden rounded-full border border-border/70 bg-muted/80 dark:bg-muted/50">
          <template v-if="row.baseline">
            <div class="quota-dash absolute inset-y-0 min-w-[6px] rounded-l-full" :style="row.baseline"></div>
            <div class="absolute inset-y-0 z-20 min-w-[6px]" :style="row.baseline">
              <i class="quota-marker absolute inset-y-0 right-0 w-0.5 bg-white text-slate-900 ring-1 ring-white dark:bg-slate-200 dark:text-slate-900 dark:ring-slate-900/60"></i>
            </div>
          </template>
          <div v-if="row.checked" class="absolute inset-y-0 z-10 rounded-full" :style="row.fill"
            :class="row.critical ? 'bg-rose-500' : row.warning ? 'bg-amber-500' : 'bg-emerald-500 dark:bg-emerald-400'"></div>
        </div>
        <p v-if="row.detail" class="wrap-anywhere text-muted-foreground">{{ row.detail }}</p>
      </li>
    </ul>
  </CollapsibleSection>
</template>
<style scoped>
.quota-dash {
  color: var(--muted-foreground);
  border: 1px dashed currentColor;
  background: repeating-linear-gradient(115deg, transparent 0 4px, color-mix(in srgb, currentColor 35%, transparent) 4px 6px);
}
/* 短轨道上浏览器可能把 dashed 边框合并为一整段。 */
.quota-marker {
  background-image: repeating-linear-gradient(currentColor 0 2px, transparent 2px 4px);
}
</style>
