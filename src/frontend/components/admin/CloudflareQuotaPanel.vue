<script setup>
import { computed } from 'vue'
import { estimateQuota } from '../../../shared/quotaEstimator.js'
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
  classA: ['R2 A 类操作', 'R2 Class A operations'],
  classB: ['R2 B 类操作', 'R2 Class B operations'],
  r2Bytes: ['R2 存储', 'R2 storage']
}
const metricName = key => Object.hasOwn(metrics, key)
  ? metrics[key][zh.value ? 0 : 1]
  : zh.value ? '资源用量' : 'Resource usage'
const rows = computed(() => {
  const u = props.usage,
    d = u?.today,
    r = u?.r2,
    p = u?.workersProject?.requests,
    w = u?.workers?.requests ?? d?.workersRequests
  return [
    ['Workers · UTC', 'workersRequests', w],
    [zh.value ? 'D1 读 · UTC' : 'D1 reads · UTC', 'rowsRead', d?.rowsRead],
    [zh.value ? 'D1 写 · UTC' : 'D1 writes · UTC', 'rowsWritten', d?.rowsWritten],
    ['DO · UTC', 'durableObjectsRequests', d?.durableObjectsRequests],
    ['DO GB-s · UTC', 'durableObjectsDuration', d?.durableObjectsDuration],
    ['R2 A · MTD', 'classA', r?.classA],
    ['R2 B · MTD', 'classB', r?.classB],
    ['D1 · MiB', 'd1Bytes', u?.d1Storage?.dbBytes],
    ['R2 · MiB', 'r2Bytes', r?.storageBytes],
    [
      zh.value ? '项目 Workers' : 'Project Workers',
      'project',
      p,
      w && p != null ? ((100 * p) / w).toFixed(1) + '%' : '—'
    ]
  ]
})
const value = (n, k) => (k.endsWith('Bytes') && Number.isFinite(n) ? (n / 1048576).toFixed(2) : format(n))
</script>
<template>
  <section data-setting-id="cf_quota_test" class="space-y-3">
    <p
      v-for="a in usage?.anomalies"
      :key="a.key"
      :class="a.level === 'critical' ? 'text-rose-700 dark:text-rose-300' : 'notice'"
    >
      ⚠ {{ metricName(a.key) }} ·
      {{
        a.reason === 'above_estimate'
          ? zh
            ? '超过预估两倍'
            : 'Above 2× estimate'
          : Math.round(a.ratio * 100) + '%'
      }}
      · {{ format(a.used) }} / {{ format(a.limit) }}
    </p>
    <div class="flex items-center justify-between">
      <h2>{{ zh ? '额度预估与实查' : 'Quota & usage' }}</h2>
      <button class="action" @click="$emit('refresh')">
        {{ busy ? t('loading') : zh ? '刷新实查' : 'Refresh usage' }}
      </button>
    </div>
    <p class="hint">{{ zh ? '预估值按当前配置计算。点击刷新可读取 Cloudflare 统计，实际用量可能延迟显示。' : 'Estimates use your current settings. Refresh to read Cloudflare usage statistics, which may be delayed.' }}</p>
    <div v-for="issue in warnings" :key="issue.code" class="notice text-sm" role="status">
      {{ zh ? issue.zh : issue.en }}
      <button v-if="issue.code === 'denied'" type="button" class="action" @click="$emit('upgrade')">
        {{ zh ? '补充权限' : 'Update permissions' }}
      </button>
    </div>
    <div class="grid gap-3 md:grid-cols-2">
      <div
        v-for="actual in [false, true]"
        :key="String(actual)"
        class="space-y-2 rounded-xl border border-border p-3 tabular-nums"
      >
        <strong>{{
          actual
            ? zh
              ? '账号实查 · 今日 / 本月'
              : 'Account · today / MTD'
            : (zh ? '草稿预估' : 'Estimate') + ' · ' + (estimate?.actualServerCount ?? '—') + ' VPS'
        }}</strong>
        <template v-for="[name, k, n, pct] in rows" :key="k">
          <div
            v-if="actual || !['project', 'r2Bytes', 'classB'].includes(k)"
            class="flex justify-between border-b border-border py-1"
          >
            <span>{{ name }}</span
            ><b class="text-right">{{ value(actual ? n : estimate?.[k], k) }} {{ pct }}
              <span v-if="estimate?.limits[k] && Number.isFinite(actual ? n : estimate[k])" class="block text-xs font-normal text-muted-foreground">
                {{ ((actual ? n : estimate[k]) / estimate.limits[k] * 100).toFixed(1) }}% · {{ value(estimate.limits[k],k) }}
              </span>
            </b>
          </div>
        </template>
        <p class="hint">
          {{
            actual
              ? zh
                ? 'UTC 今日、当月累计、实时存储。项目占比按账号请求计算。'
                : 'UTC today, MTD, live storage. Project share of account requests.'
              : zh
                ? '按实际心跳估算，D1 含十年归档增量。实查后计入当前容量。'
                : 'Report-based, including 10 years of D1 archives. Refresh to include current size.'
          }}
        </p>
      </div>
    </div>
  </section>
</template>
