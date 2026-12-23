<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { currentLang } from './i18n.js'
import { routePlan, allPermissions } from './cloudflare.js'
import { flash, jumpToSetting } from './settingFocus.js'
const props = defineProps({ draft: Object, saved: Object, report: Object, count: Number })
const zh = computed(() => currentLang.value === 'zh')
const small = window.matchMedia('(max-width:767px),(max-height:500px)')
const open = ref(!small.matches),
  live = ref(false),
  bar = ref(),
  top = ref(0)
const resize = () => (open.value = !small.matches)
let observer
onMounted(() => {
  small.addEventListener('change', resize)
  const header = document.querySelector('[data-app-header]')
  if (header) {
    observer = new ResizeObserver(() => (top.value = header.getBoundingClientRect().height))
    observer.observe(header)
  }
})
onBeforeUnmount(() => {
  observer?.disconnect()
  small.removeEventListener('change', resize)
})
const dirty = computed(() => JSON.stringify(props.draft) !== JSON.stringify(props.saved))
const state = computed(() => (live.value && dirty.value ? props.saved : props.draft))
const plan = computed(() => routePlan(state.value))
const ok = (k) => props.report?.capabilities?.[k]?.status === 'ok'
const ready = computed(() => plan.value.required.filter(ok).length)
const short = {
  workersScripts: 'Scripts',
  waf: 'Zone WAF',
  access: 'Access',
  accessOrg: 'Org',
  turnstile: 'Turnstile',
  r2: 'R2',
  cache_rules: 'Cache',
  transform_rules: 'Transform',
  analytics: 'Analytics',
  zones: 'Zone',
  dns: 'DNS',
  workers_routes: 'Routes'
}
const label = (a, b) => (zh.value ? a : b)
const sides = computed(() => [
  label('管理', 'Admin'),
  plan.value.r2 ? 'R2' : plan.value.visitor ? 'SSR' : label('游客↗', 'Web↗'),
  (props.count ?? '—') + (plan.value.agent ? ' VPS' : ' VPS↗')
])
const graph = computed(() => {
  const s = state.value,
    { visitor: v, r2: r, agent: a } = plan.value
  const nodes = [],
    edges = []
  const follow = label('跟随管理侧 ↗', 'Follow Admin ↗')
  const node = (side, x, y, w, title, sub, id, keys = [], on = true, h = 38) =>
    nodes.push({ side, x, y, w, title, sub, id, keys, on, h })
  const line = (side, d, id, on = true, text = '', x = 0, y = 0, push = false) =>
    edges.push({ side, d, id, on, text, x, y, push, follow: text === follow })
  const admin = 'cf_waf_panel_hosts',
    visitor = 'visitor_host_mode',
    agent = 'agent_host_mode'
  const own = label('独立 Host ☆', 'Dedicated ☆')
  const host = (raw, fallback) =>
    (raw || fallback || '—').split(',')[0].replace(/^(.{4}).{3,}(.{4})$/, '$1…$2')
  node(0, 6, 20, 122, label('管理员', 'Admin'), 'Login', admin)
  node(1, 6, 89, 122, label('游客', 'Visitor'), s.is_public === 'true' ? 'Public' : 'Private', visitor)
  node(2, 6, 158, 122, (props.count ?? '—') + ' VPS', label('探针', 'Agents'), agent)
  line(0, 'M128 39 H322', admin)
  line(1, 'M128 99 C197 99 225 46 322 46', visitor, !v, follow, 229, 54)
  line(1, 'M128 117 H322', visitor, v, own, 228, 107)
  line(2, 'M128 166 C279 166 289 53 322 53', agent, !a, follow, 222, 135)
  line(2, 'M128 186 H322', agent, a, own, 228, 178)
  node(
    0,
    326,
    20,
    144,
    'Admin Host',
    host(s.cf_waf_panel_hosts, s.panel),
    admin,
    s.extraAdmin ? ['workersScripts'] : ['zones']
  )
  node(
    0,
    490,
    20,
    144,
    'Edge WAF',
    s.cf_waf_rate_limit_enabled ? s.cf_waf_rate_limit_10s + ' / IP / 10s' : 'Custom',
    'admin_waf_enabled',
    ['waf'],
    s.admin_waf_enabled
  )
  node(
    0,
    654,
    20,
    144,
    'Zero Trust',
    s.cf_access_scope === 'whole_host' ? 'Host' : '/admin*',
    'cf_access_enabled',
    ['access', 'accessOrg'],
    s.cf_access_enabled
  )
  node(0, 818, 20, 144, 'Turnstile', 'Login', 'sec_turnstile', ['turnstile'], s.login)
  ;['admin_waf_enabled', 'cf_access_enabled', 'sec_turnstile'].forEach((id, i) =>
    line(0, 'M' + (470 + i * 164) + ' 39 h17', id)
  )
  line(0, 'M962 39 H1020', 'sec_surge')
  node(
    1,
    326,
    89,
    144,
    'Visitor Host',
    host(s.visitor_only_hosts, '—'),
    visitor,
    r ? ['dns', 'workers_routes'] : ['workersScripts'],
    v
  )
  line(1, 'M470 101 Q492 85 536 85', 'cf_static', r, 'R2 ☆', 501, 79)
  line(1, 'M470 116 Q492 131 536 131', visitor, v && !r, 'SSR', 503, 142)
  node(1, 540, 66, 146, 'Transform', 'Headers', 'cf_static', ['transform_rules'], r)
  node(1, 704, 66, 118, 'Cache', 'Edge TTL', 'cf_static', ['cache_rules'], r)
  node(1, 840, 66, 122, 'R2', label('静态站点', 'Static'), 'cf_static', ['r2', 'waf'], r)
  line(1, 'M686 85 h15', 'cf_static', r)
  line(1, 'M822 85 h15', 'cf_static', r)
  if (r)
    line(
      1,
      'M1024 85 H966',
      'cf_static',
      true,
      (s.static_visitor_push_interval_sec || 120) + label('s 推', 's'),
      993,
      78,
      true
    )
  node(
    1,
    540,
    112,
    198,
    'Edge WAF',
    'Worker SSR',
    'visitor_waf_enabled',
    ['waf'],
    v && !r && s.visitor_waf_enabled
  )
  node(1, 760, 112, 202, 'Turnstile', 'Visitor', 'visitor_turnstile', ['turnstile'], !r && s.global)
  line(1, 'M738 131 h19', 'visitor_turnstile', v && !r)
  line(1, 'M962 131 Q996 131 1021 116', visitor, v && !r)
  node(2, 326, 158, 174, 'Agent Host', host(s.agent_report_hosts, '—'), agent, ['workersScripts'], a)
  node(2, 526, 158, 198, 'Path + UA', 'WS · HTTP', 'sec_report')
  node(2, 750, 158, 212, 'Edge WAF', 'Path + UA', 'agent_waf_enabled', ['waf'], s.agent_waf_enabled)
  line(2, 'M500 177 h23', 'sec_report', a)
  line(2, 'M724 177 h23', 'agent_waf_enabled', a)
  line(2, 'M962 177 H1021', agent, a)
  node(0, 1024, 20, 150, 'CFSMX Worker', 'Surge Shield', 'sec_surge', [], s.surge_shield_mode !== 'off', 110)
  node(2, 1024, 158, 150, 'DO → D1', label('聚合与归档', 'Archive'), 'cf_quota_test', ['analytics'], true, 38)
  line(2, 'M1099 130 V155', 'cf_quota_test')
  return { nodes, edges }
})
watch(
  () => props.draft,
  async (s, prev) => {
    const changes = Object.keys(s).filter((k) => s[k] !== prev[k])
    if (!changes.length) return
    live.value = false
    await nextTick()
    const sides = new Set(
      changes.map((k) => (/visitor|global|public/.test(k) ? 1 : /agent|^ua$|discovery/.test(k) ? 2 : 0))
    )
    bar.value?.querySelectorAll(open.value ? 'g[data-side]' : 'span[data-side]').forEach((el) => {
      if (!sides.has(Number(el.dataset.side))) return
      const key = el.dataset.target
      const specific = changes.map((k) =>
        k.startsWith('cf_access')
          ? 'cf_access_enabled'
          : k.startsWith('cf_waf_rate')
            ? 'admin_waf_enabled'
            : k.startsWith('static_visitor_') && k !== 'static_visitor_mode'
              ? 'cf_static'
              : k.startsWith('surge')
                ? 'sec_surge'
                : k.endsWith('_waf_enabled')
                  ? k
                  : null
      )
      if (
        !open.value ||
        specific.includes(null) ||
        specific.includes(key) ||
        !graph.value.edges.some((e) => specific.includes(e.id))
      )
        flash(el, 'cfsmx-flash-svg')
    })
  }
)
</script>
<template>
  <div
    ref="bar"
    data-topology
    class="sticky z-30 rounded-xl border border-border bg-card shadow-md text-xs"
    :style="{ top: top + 'px' }"
  >
    <div class="flex items-center gap-1 py-1.5 px-3 text-[11px] whitespace-nowrap">
      <div class="flex flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap">
        <span v-for="(item, i) in sides" :key="i" :data-side="i" class="h-6 rounded-full bg-muted px-2 py-1">{{
          item
        }}</span>
        <span class="px-1" :class="ready === plan.required.length ? 'green' : 'amber'"
          >{{ ready === plan.required.length ? '✓' : '+' }} {{ ready }}/{{ plan.required.length }}</span
        >
      </div>
      <button v-if="dirty" class="h-6 rounded-full bg-muted px-2" :aria-pressed="live" @click="live = !live">
        {{ live ? label('线上实态', 'Live') : label('草稿预览', 'Draft') }} ⇄
      </button>
      <button class="h-6 font-semibold" :aria-expanded="open" @click="open = !open">
        {{ open ? label('收起拓扑', 'Collapse') : label('展开拓扑', 'Expand') }} {{ open ? '⌃' : '⌄' }}
      </button>
    </div>
    <div class="cf-collapse-grid" :data-open="open" :inert="!open">
      <div class="cf-collapse-inner">
        <div class="viewport">
          <svg viewBox="0 0 1180 202" preserveAspectRatio="xMidYMid meet" role="group" :aria-label="label('路由拓扑', 'Routing')">
            <defs>
              <marker
                id="cf-tip"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto"
              >
                <path d="M0 0L10 5L0 10Z" fill="context-stroke" />
              </marker>
            </defs>
            <rect x="305" y="2" width="676" height="198" rx="15" class="cloud" />
            <text x="324" y="14" text-anchor="start" class="heading">
              Cloudflare API · {{ label('托管能力', 'Managed services') }}
            </text>
            <text x="959" y="14" text-anchor="end">
              {{ label('当前路径', 'Required') }} · {{ ready }} / {{ plan.required.length }}
            </text>
            <g
              role="button"
              tabindex="0"
              @click="jumpToSetting('cf_token_template')"
              @keydown.enter="jumpToSetting('cf_token_template')"
            >
              <title>{{ label('CF 原生层', 'CF Native') }}</title>
              <rect x="146" y="2" width="39" height="198" rx="12" fill="var(--muted)" />
            </g>
            <g
              v-for="e in graph.edges"
              :data-target="e.id"
              :key="e.d"
              :data-side="e.side"
              :class="{ off: !e.on, amber: e.text && !e.push && e.on }"
              role="button"
              tabindex="0"
              :aria-label="e.text || e.id"
              @click="jumpToSetting(e.id)"
              @keydown.enter="jumpToSetting(e.id)"
            >
              <path :d="e.d" stroke="transparent" stroke-width="16" fill="none" />
              <path
                :d="e.d"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                :stroke-dasharray="!e.on || e.push || e.follow ? '6 4' : null"
                marker-end="url(#cf-tip)"
              />
            </g>
            <g class="native-label" aria-hidden="true" @click="jumpToSetting('cf_token_template')">
              <text transform="translate(163 67) rotate(-90)">{{ label('CF 原生层', 'CF Native') }}</text>
              <text transform="translate(163 140) rotate(-90)">DDoS</text>
              <text transform="translate(179 140) rotate(-90)">{{ label('自动清洗', 'Auto filter') }}</text>
              <text transform="translate(179 67) rotate(-90)">{{ label('免 Token', 'No Token') }}</text>
            </g>
            <!-- 文字置于全部线路上层，避免交叉分支遮挡或截获点击。 -->
            <text
              v-for="e in graph.edges.filter(edge => edge.text)"
              :key="'label-' + e.d"
              :x="e.x"
              :y="e.y"
              class="wire"
              :data-side="e.side"
              :class="{ off: !e.on, amber: !e.push && e.on }"
              aria-hidden="true"
              @click="jumpToSetting(e.id)"
            >{{ e.text }}</text>
            <g
              v-for="n in graph.nodes"
              :data-target="n.id"
              :key="n.title + n.x + n.y"
              :data-side="n.side"
              :class="{ off: !n.on }"
              role="button"
              tabindex="0"
              @click="jumpToSetting(n.id)"
              @keydown.enter="jumpToSetting(n.id)"
              :transform="'translate(' + (n.x + n.w / 2) + ' ' + (n.y + n.h / 2) + ')'"
            >
              <title>
                {{ n.keys.map((k) => allPermissions[k]).join(' + ') || label('免 CF Token', 'No CF Token') }}
              </title>
              <rect
                :x="-n.w / 2"
                :y="-n.h / 2"
                :width="n.w"
                :height="n.h"
                rx="10"
                fill="var(--card)"
                stroke="currentColor"
                stroke-width="1.7"
              />
              <text y="-6" class="heading">{{ n.title }}</text>
              <text y="4">{{ n.sub }}</text>
              <text y="14" :class="n.keys.every(ok) ? 'green' : 'amber'">
                {{
                  n.keys.length
                    ? n.keys.map((k) => (ok(k) ? '✓' : '+') + short[k]).join(' ')
                    : label('免 CF Token', 'No CF Token')
                }}
              </text>
            </g>
          </svg>
        </div>
      </div>
    </div>
  </div>
</template>
<style scoped>
.viewport {
  max-height: 196px;
  overflow: auto;
  padding: 0 4px 2px;
}
svg {
  display: block;
  margin: auto;
  max-width: 1120px;
  max-height: 194px;
  width: 100%;
  min-width: 940px;
  text-anchor: middle;
  font-size: 8.5px;
  color: var(--foreground);
}
.cloud {
  fill: color-mix(in srgb, #f97316 5%, var(--card));
  stroke: #ea8534;
  stroke-width: 1.6;
}
g {
  cursor: pointer;
}
g:hover,
g:focus-visible {
  filter: drop-shadow(0 0 3px currentColor);
}
text {
  fill: currentColor;
  font-weight: 550;
}
.heading {
  font-weight: 600;
  font-size: 10.5px;
}
.native-label text {
  cursor: pointer;
  stroke: var(--muted);
  stroke-width: 4;
  stroke-linejoin: round;
  paint-order: stroke;
}
.wire[data-side] {
  font-size: 8px;
  cursor: pointer;
  stroke-dasharray: none;
  stroke: var(--card);
  stroke-width: 4;
  paint-order: stroke;
}
[data-side='0'] {
  color: light-dark(#6d28d9, #c4b5fd);
}
[data-side='1'],
.green {
  color: light-dark(#047857, #6ee7b7);
}
[data-side='2'] {
  color: light-dark(#1d4ed8, #93c5fd);
}
.off[data-side] {
  color: var(--muted-foreground);
  stroke-dasharray: 5 3;
}
.amber,
.amber[data-side] {
  color: light-dark(#92400e, #fcd34d);
}
:global(.dark) [data-topology] {
  color-scheme: dark;
}
@media (max-width: 767px), (max-height: 500px) {
  .viewport {
    max-height: 36dvh;
  }
}
</style>
<style>
.cfsmx-flash-target {
  animation: cf-target 0.7s ease-in-out 3;
}
.cfsmx-flash-svg {
  animation: cf-glow 0.7s ease-in-out 3;
}
@keyframes cf-target {
  50% {
    outline: 3px solid #f59e0b;
    box-shadow: 0 0 0 7px #f59e0b55;
  }
}
@keyframes cf-glow {
  50% {
    filter: drop-shadow(0 0 5px #f59e0b) drop-shadow(0 0 2px #f59e0b);
    color: #e8790b;
  }
}
@media (prefers-reduced-motion: reduce) {
  .cfsmx-flash-target,
  .cfsmx-flash-svg {
    animation: none;
    outline: 3px solid #f59e0b;
  }
}
</style>
