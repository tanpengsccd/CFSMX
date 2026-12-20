<script setup>
import { Icon } from '@iconify/vue'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { showAdminToast } from '../../composables/useAdminSession.js'
import { adminPost, buildTokenUrls, copyTextToClipboard } from '../../utils/adminApi.js'
import { getApiBaseByIndex } from '../../utils/config.js'
import { t } from './i18n.js'
import LockedControlGuard from './LockedControlGuard.vue'
import SegmentedControl from './SegmentedControl.vue'

const EXPIRE_DAY_OPTIONS = [
  { value: 30, label: '30d' },
  { value: 90, label: '90d' },
  { value: 365, label: '365d' },
  { value: 0, label: 'Never' }
]

const props = defineProps({
  prefill: { type: Object, default: null },
  apiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['prefilled'])
const urls = computed(() => buildTokenUrls(baseOrigin.value))
const addresses = computed(() => [
  [t('apiRootLabel'), urls.value.root],
  ['REST API v1', urls.value.rest],
  ['MCP', urls.value.mcp]
])
const nameInput = ref(null)
const passwordInput = ref(null)
const loading = ref(false)
const busy = ref(false)
const tokens = ref([])
const auditLogs = ref([])
const envKeyConfigured = ref(false)

// Issue Static Token Form
const newName = ref('')
const newScope = ref('read')
const newExpireDays = ref(90)
const issuePassword = ref('')
const createdPlaintext = ref('')

// Inline Password-Confirmed Revoke Bar
const revokingId = ref('')
const revokePassword = ref('')

const baseOrigin = computed(() => getApiBaseByIndex(props.apiIndex) || (typeof window !== 'undefined' ? window.location.origin : ''))
const mcpEndpoint = computed(() => `${baseOrigin.value}/mcp`)
const openApiEndpoint = computed(() => `${baseOrigin.value}/api/openapi.json`)

const loadAll = async () => {
  loading.value = true
  try {
    const [tokRes, logRes] = await Promise.all([
      adminPost({ action: 'api_token_list' }, props.apiIndex),
      adminPost({ action: 'audit_log_list', limit: 30 }, props.apiIndex)
    ])
    if (!tokRes.error && tokRes.data) {
      tokens.value = Array.isArray(tokRes.data.tokens) ? tokRes.data.tokens : []
      envKeyConfigured.value = Boolean(tokRes.data.env_key_configured)
    }
    if (!logRes.error && logRes.data) {
      auditLogs.value = Array.isArray(logRes.data.logs) ? logRes.data.logs : []
    }
  } finally {
    loading.value = false
  }
}

const copyVal = async (val) => {
  if (await copyTextToClipboard(val)) {
    showAdminToast(t('copiedBtn'), 'success')
  } else {
    showAdminToast(t('apiCopyFailed'), 'error')
  }
}

const copySnippet = async (kind) => {
  const snippet = kind === 'http'
    ? JSON.stringify({
        mcpServers: {
          'cfsmx': {
            url: mcpEndpoint.value,
            headers: { Authorization: 'Bearer cfsmx_<YOUR_API_TOKEN>' }
          }
        }
      }, null, 2)
    : JSON.stringify({
        mcpServers: {
          'cfsmx': {
            command: 'node',
            args: ['scripts/mcp-stdio-bridge.mjs'],
            env: { CFSMX_URL: baseOrigin.value, CFSMX_TOKEN: 'cfsmx_<YOUR_API_TOKEN>' }
          }
        }
      }, null, 2)
  await copyVal(snippet)
}

const issueToken = async () => {
  if (busy.value || !newName.value.trim()) return
  if (!issuePassword.value) {
    showAdminToast(t('apiMcpRevokeConfirmPrompt'), 'error')
    return
  }
  busy.value = true
  createdPlaintext.value = ''
  try {
    const res = await adminPost({
      action: 'api_token_create',
      name: newName.value.trim(),
      scope: newScope.value,
      expires_in_days: Number(newExpireDays.value) || 0,
      password: issuePassword.value
    }, props.apiIndex)
    if (res.error) {
      showAdminToast(res.error, 'error')
      return
    }
    createdPlaintext.value = res.data?.token || ''
    newName.value = ''
    issuePassword.value = ''
    showAdminToast('Token created ✓', 'success')
    await loadAll()
  } finally {
    busy.value = false
  }
}

const openRevoke = (id) => {
  revokingId.value = revokingId.value === id ? '' : id
  revokePassword.value = ''
}

const confirmRevoke = async (id) => {
  if (busy.value || !revokePassword.value) return
  busy.value = true
  try {
    const res = await adminPost({
      action: 'api_token_delete',
      id,
      password: revokePassword.value
    }, props.apiIndex)
    if (res.error) {
      showAdminToast(res.error, 'error')
      return
    }
    revokingId.value = ''
    revokePassword.value = ''
    showAdminToast('Token revoked ✓', 'success')
    await loadAll()
  } finally {
    busy.value = false
  }
}

const isOAuth = (item) => String(item?.token_prefix || '').startsWith('oauth_') || String(item?.name || '').toLowerCase().includes('oauth')

const formatTime = (ms) => {
  if (!ms) return '—'
  const d = new Date(Number(ms))
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString([], { hour12: false })
}

const applyPrefill = async () => {
  if (!props.prefill || !nameInput.value) return
  newName.value = props.prefill.name
  newScope.value = props.prefill.scope
  issuePassword.value = ''
  await nextTick()
  if (!nameInput.value || !props.prefill) return
  const input = passwordInput.value || nameInput.value
  input.focus({ preventScroll: true })
  input.scrollIntoView({ block: 'center' })
  emit('prefilled')
}

onMounted(applyPrefill)
watch(() => props.prefill, applyPrefill)
watch(() => props.apiIndex, () => {
  issuePassword.value = revokePassword.value = createdPlaintext.value = revokingId.value = ''
  tokens.value = auditLogs.value = []
  loadAll()
})
onMounted(loadAll)
</script>

<template>
  <div class="mx-auto w-full max-w-[1160px] space-y-5 py-4 sm:px-6 sm:py-6">
    <!-- Card 1: Quick Connect & Client Config (Full Width) -->
    <section class="rounded-xl border border-border bg-card p-5 text-xs">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 class="text-sm font-bold text-foreground">{{ t('apiMcpQuickTitle') }}</h2>
          <p class="mt-0.5 text-muted-foreground">{{ t('apiMcpQuickDesc') }}</p>
          <p class="mt-1 text-muted-foreground">{{ t('bridgeCompat') }}</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-slate-950" @click="copySnippet('http')">
            <Icon icon="tabler:code" width="14" height="14" />
            <span>{{ t('apiMcpCopyHttpBtn') }}</span>
          </button>
          <button type="button" class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 font-medium text-foreground hover:bg-muted" @click="copySnippet('stdio')">
            <Icon icon="tabler:terminal-2" width="14" height="14" />
            <span>{{ t('apiMcpCopyStdioBtn') }}</span>
          </button>
        </div>
      </div>

      <div class="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
        <div class="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5">
          <div class="mb-1 text-[11px] text-muted-foreground">MCP Streamable HTTP / OAuth 2.1</div>
          <div class="flex items-center justify-between gap-2">
            <code class="truncate font-mono text-xs text-foreground">{{ mcpEndpoint }}</code>
            <button type="button" class="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground" @click="copyVal(mcpEndpoint)">
              <Icon icon="tabler:copy" width="13" height="13" /><span>{{ t('copyBtn') }}</span>
            </button>
          </div>
        </div>
        <div class="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5">
          <div class="mb-1 text-[11px] text-muted-foreground">OpenAPI 3.1 Spec</div>
          <div class="flex items-center justify-between gap-2">
            <code class="truncate font-mono text-xs text-foreground">{{ openApiEndpoint }}</code>
            <button type="button" class="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground" @click="copyVal(openApiEndpoint)">
              <Icon icon="tabler:copy" width="13" height="13" /><span>{{ t('copyBtn') }}</span>
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Card 2: Authorized Tokens & OAuth Clients (Full Width) -->
    <section class="rounded-xl border border-border bg-card p-5 text-xs">
      <div class="mb-3 flex items-center justify-between">
        <div class="flex items-center gap-2">
          <h2 class="text-sm font-bold text-foreground">{{ t('apiMcpTokensTitle') }}</h2>
          <span class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">{{ tokens.length }}</span>
        </div>
        <button type="button" :disabled="loading" class="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-border px-2.5 sm:h-7 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground" @click="loadAll">
          <Icon icon="tabler:refresh" width="13" height="13" :class="loading ? 'animate-spin' : ''" />
          <span class="sr-only sm:not-sr-only">{{ t('refreshCacheBtn') }}</span>
        </button>
      </div>

      <div class="mb-3 divide-y divide-border rounded-lg border border-border bg-muted/40 px-3">
        <div v-for="[label, url] in addresses" :key="url" class="flex items-center gap-2 py-1.5">
          <div class="min-w-0 flex-1 sm:flex sm:items-center sm:gap-3">
            <span class="block shrink-0 text-[11px] text-muted-foreground sm:w-40">{{ label }}</span>
            <code class="break-all font-mono text-foreground">{{ url }}</code>
          </div>
          <button type="button" :aria-label="t('copyBtn') + ' ' + label" class="inline-flex h-9 shrink-0 items-center gap-1 rounded-md px-2 text-foreground hover:bg-muted" @click="copyVal(url)">
            <Icon icon="tabler:copy" width="14" height="14" />{{ t('copyBtn') }}
          </button>
        </div>
      </div>

      <p v-if="!tokens.length && !loading" class="py-6 text-center text-muted-foreground">{{ t('apiMcpTokensEmpty') }}</p>
      <div v-else class="divide-y divide-border/60">
        <div v-for="item in tokens" :key="item.id" class="py-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-semibold text-foreground">{{ item.name }}</span>
              <span
                class="rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                :class="isOAuth(item) ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400' : 'bg-muted text-muted-foreground'"
              >
                {{ isOAuth(item) ? 'OAuth 2.1' : 'Static' }}
              </span>
              <span
                class="rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                :class="item.scope === 'full' ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-muted text-muted-foreground'"
              >
                {{ item.scope === 'full' ? t('apiMcpScopeFull') : t('apiMcpScopeRead') }}
              </span>
            </div>
            <div class="flex items-center gap-3">
              <code class="rounded bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">{{ item.token_prefix }}</code>
              <span class="hidden font-mono text-[11px] text-muted-foreground sm:inline">{{ formatTime(item.last_used_at || item.created_at) }}</span>
              <button
                type="button"
                class="h-7 rounded-md px-2.5 text-[11px] font-medium transition-colors"
                :class="revokingId === item.id ? 'bg-rose-500/15 text-rose-500' : 'text-muted-foreground hover:bg-rose-500/10 hover:text-rose-500'"
                @click="openRevoke(item.id)"
              >
                {{ t('apiMcpRevokeBtn') }}
              </button>
            </div>
          </div>

          <!-- Inline Rose-Tinted Password Confirmation Bar (Dark-Mode Native Input!) -->
          <div
            v-if="revokingId === item.id"
            class="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5"
          >
            <span class="flex items-center gap-1.5 text-rose-600 dark:text-rose-300">
              <Icon icon="tabler:alert-triangle" width="15" height="15" />
              <span>{{ t('revokeNeedPassword') }}</span>
            </span>
            <div class="flex flex-wrap items-center gap-2">
              <input
                v-model="revokePassword"
                type="password"
                autocomplete="current-password"
                :placeholder="t('adminPassword')"
                class="h-7 w-44 rounded-md border border-input bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-rose-500 focus:outline-none"
                @keyup.enter="confirmRevoke(item.id)"
              >
              <LockedControlGuard :locked="!revokePassword" :reason="t('revokeNeedPassword')" :visible-reason="false" :block="false">
        <button
                type="button"
                :disabled="busy"
                class="h-7 rounded-md bg-rose-600 px-3 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                @click="confirmRevoke(item.id)"
              >
                {{ t('apiMcpRevokeConfirmBtn') }}
              </button>
        </LockedControlGuard>
              <button type="button" class="text-[11px] text-muted-foreground hover:text-foreground" @click="revokingId = ''">
                {{ t('cancelBtn') }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Bottom Row: Card 3 (Issue Token 42%) + Card 4 (Audit Log 58%) -->
    <div class="grid grid-cols-1 gap-5 lg:grid-cols-12">
      <!-- Card 3: Issue Static API Token -->
      <section class="rounded-xl border border-border bg-card p-5 text-xs lg:col-span-5 space-y-3.5">
        <h2 class="text-sm font-bold text-foreground">{{ t('apiMcpIssueTitle') }}</h2>

        <div>
          <label class="mb-1.5 block font-medium text-muted-foreground">{{ t('apiMcpTokenNameLabel') }}</label>
          <input
            ref="nameInput"
            v-model.trim="newName"
            :aria-label="t('apiMcpTokenNameLabel')"
            type="text"
            :placeholder="t('apiMcpTokenNamePlaceholder')"
            class="h-9 w-full rounded-lg border border-input bg-background px-3 text-foreground placeholder:text-muted-foreground focus:border-emerald-500 focus:outline-none"
          >
        </div>

        <div>
          <label class="mb-1.5 block font-medium text-muted-foreground">{{ t('apiMcpScopeLabel') }}</label>
          <div class="grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted/50 p-1">
            <button
              type="button"
              class="h-7 rounded-md font-medium transition-colors"
              :class="newScope === 'read' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'"
              :aria-pressed="newScope === 'read'"
              @click="newScope = 'read'"
            >
              {{ t('apiMcpScopeRead') }}
            </button>
            <button
              type="button"
              class="h-7 rounded-md font-medium transition-colors"
              :class="newScope === 'full' ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'"
              :aria-pressed="newScope === 'full'"
              @click="newScope = 'full'"
            >
              {{ t('apiMcpScopeFull') }}
            </button>
          </div>
        </div>

        <div class="space-y-3">
          <div>
            <label class="mb-1.5 block font-medium text-muted-foreground">{{ t('apiMcpExpireLabel') }}</label>
            <SegmentedControl v-model="newExpireDays" :options="EXPIRE_DAY_OPTIONS" size="sm" />
          </div>
          <div>
            <label class="mb-1.5 block font-medium text-muted-foreground">{{ t('adminPassword') }}</label>
            <input
              ref="passwordInput" id="api-token-password"
              v-model="issuePassword"
              type="password"
              autocomplete="current-password"
              class="h-9 w-full rounded-lg border border-input bg-background px-3 text-foreground focus:border-emerald-500 focus:outline-none"
            >
          </div>
        </div>

        <p v-if="newScope === 'full'" role="alert" class="rounded-lg bg-amber-500/10 p-3 text-amber-900 dark:text-amber-200">{{ t('fullScopeWarning') }}</p>
        <LockedControlGuard :locked="!newName.trim() || !issuePassword" :reason="t(!newName.trim() ? 'issueNeedName' : 'issueNeedPassword')">
        <button
          type="button"
          :disabled="busy"
          class="h-9 w-full rounded-lg bg-emerald-600 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-500 dark:text-slate-950"
          @click="issueToken"
        >
          {{ t('apiMcpIssueBtn') }}
        </button>
        </LockedControlGuard>

        <div v-if="createdPlaintext" class="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3">
          <div class="flex items-center justify-between gap-2">
            <code class="break-all font-mono text-[11px] text-emerald-700 dark:text-emerald-300">{{ createdPlaintext }}</code>
            <button type="button" class="shrink-0 rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white" @click="copyVal(createdPlaintext)">
              {{ t('copyBtn') }}
            </button>
          </div>
          <div class="mt-2 border-t border-emerald-500/30 pt-2">
            <span class="text-[11px] text-muted-foreground">{{ t('apiRootLabel') }}</span>
            <div class="flex items-center justify-between gap-2">
              <code class="break-all font-mono text-[11px] text-foreground">{{ urls.root }}</code>
              <button type="button" class="shrink-0 rounded border border-emerald-500/40 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-500/10 dark:text-emerald-300" @click="copyVal(urls.root)">
                {{ t('apiCopyAddress') }}
              </button>
            </div>
          </div>
        </div>

        <p class="text-center text-[11px] text-muted-foreground">{{ t('apiMcpOnceHint') }}</p>
      </section>

      <!-- Card 4: Recent Audit Log -->
      <section class="rounded-xl border border-border bg-card p-5 text-xs lg:col-span-7">
        <div class="mb-3 flex items-center justify-between">
          <h2 class="text-sm font-bold text-foreground">{{ t('apiMcpAuditTitle') }}</h2>
          <span class="font-mono text-[11px] text-muted-foreground">{{ auditLogs.length }}</span>
        </div>

        <p v-if="!auditLogs.length" class="py-10 text-center text-muted-foreground">{{ t('apiMcpAuditEmpty') }}</p>
        <div v-else class="max-h-72 overflow-y-auto">
          <table class="w-full text-left text-[11px]">
            <thead class="sticky top-0 bg-card text-muted-foreground">
              <tr class="border-b border-border/70">
                <th class="py-2 pr-3 font-medium">Time</th>
                <th class="py-2 pr-3 font-medium">Actor</th>
                <th class="py-2 pr-3 font-medium">Action</th>
                <th class="py-2 text-right font-medium">Target</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border/50">
              <tr v-for="log in auditLogs" :key="log.id">
                <td class="whitespace-nowrap py-2 pr-3 font-mono text-muted-foreground">{{ formatTime(log.created_at) }}</td>
                <td class="py-2 pr-3 font-medium text-foreground">{{ log.actor_name || log.actor_type }}</td>
                <td class="py-2 pr-3 font-mono text-foreground">{{ log.action }}</td>
                <td class="max-w-[180px] truncate py-2 text-right text-muted-foreground" :title="log.summary">{{ log.summary || log.target_id || '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </div>
</template>
