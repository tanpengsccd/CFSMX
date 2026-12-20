import assert from 'node:assert/strict'
import test from 'node:test'
import { parseServerBackup as parseBackupJson } from '../src/shared/backup.js'
import en from '../src/frontend/locales/en.js'
import zh from '../src/frontend/locales/zh.js'
import {
  areAdminRouteQueriesEqual,
  BILLING_CYCLES,
  buildAdminRouteQuery,
  buildAssetSshCommand,
  buildCloudflareTokenTemplateUrl,
  buildCloudflareTurnstileDashboardUrl,
  ddnsFlagsToRecordTypes,
  ddnsRecordTypesToFlags,
  hydrateAdminServerForEdit,
  isValidFqdn,
  mergeAdminServerFields,
  normalizeBillingCycle,
  normalizeGithubTreeUrl,

  parseDdnsDomains,
  toSafeHttpUrl
} from '../src/frontend/utils/adminApi.js'
import {
  buildAutoDiscoveryInstallCommand,
  buildCustomInstallCommand,
  buildUninstallCommand
} from '../src/shared/installCommand.js'
import {
  isChunkLoadError
} from '../src/frontend/utils/chunkRecovery.js'
import { computeBinarySpeedAxis, formatAgentVersion } from '../src/frontend/utils/format.js'
import { shouldRequireVisitorTurnstile } from '../src/frontend/utils/turnstile.js'
import {
  isNarrowViewport,
  NARROW_VIEWPORT_BREAKPOINT_PX,
  openUrlInNewTab,
  shouldOpenEditInNewTab
} from '../src/frontend/utils/viewport.js'

test('zh and en locales have 100% key parity for Gen-2 visitor + admin UI', () => {
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  const missingInEn = zhKeys.filter(k => !(k in en))
  const missingInZh = enKeys.filter(k => !(k in zh))
  assert.deepEqual(missingInEn, [], `Missing keys in en.js: ${missingInEn.join(', ')}`)
  assert.deepEqual(missingInZh, [], `Missing keys in zh.js: ${missingInZh.join(', ')}`)
})

test('normalizeGithubTreeUrl validates GitHub tree URLs strictly', () => {
  assert.equal(
    normalizeGithubTreeUrl('https://github.com/example/demo-theme/tree/dist'),
    'https://github.com/example/demo-theme/tree/dist'
  )
  assert.equal(normalizeGithubTreeUrl('http://github.com/a/b/tree/main'), '')
  assert.equal(normalizeGithubTreeUrl('https://evil.example.com/a/b/tree/main'), '')
  assert.equal(normalizeGithubTreeUrl('https://github.com/a/b/tree/main?x=1'), '')
  assert.equal(normalizeGithubTreeUrl('https://github.com/a/b/tree/../main'), '')
})

test('parseBackupJson handles array-only and full { servers, settings } backup payloads', () => {
  const arr = parseBackupJson('[{"id":"1"}]')
  assert.equal(arr.servers.length, 1)
  assert.equal(arr.settings, null)

  const full = parseBackupJson('{"servers":[{"id":"2"}],"settings":{"site":{"site_title":"X"}}}')
  assert.equal(full.servers.length, 1)
  assert.equal(full.settings.site.site_title, 'X')
})

test('installCommand builders generate valid Linux, Windows, Docker, Auto-Discovery and Uninstall commands', () => {
  const linux = buildCustomInstallCommand({
    host: 'https://monitor.example.com',
    targetOs: 'linux',
    serverId: 'srv-123',
    secret: 'sec-456'
  })
  assert.ok(linux.includes('https://monitor.example.com/install-agent.sh'))
  assert.ok(linux.includes('-url=https://monitor.example.com/update'))
  assert.ok(linux.includes('-id=srv-123'))
  assert.ok(linux.includes('sec-456'))

  const auto = buildAutoDiscoveryInstallCommand({
    host: 'https://monitor.example.com',
    targetOs: 'linux',
    secret: 'sec-456',
    name: 'jp-node'
  })
  assert.ok(auto.includes('-url=https://monitor.example.com/update'))
  assert.equal(auto.includes('-id='), false)
  assert.ok(auto.includes("-name='jp-node'"))

  const uninstall = buildUninstallCommand({
    host: 'https://monitor.example.com',
    targetOs: 'linux'
  })
  assert.ok(uninstall.includes('uninstall'))
})

for (const build of [buildCustomInstallCommand, buildAutoDiscoveryInstallCommand]) {
  for (const targetOs of ['linux', 'mac', 'windows']) {
    test(`${build.name} uses the panel bootstrap and falls back to GitHub on ${targetOs}`, () => {
      const panel = 'https://monitor.example.com/base'
      const extension = targetOs === 'windows' ? 'ps1' : 'sh'
      const upstream = `https://raw.githubusercontent.com/huilang-me/cfsm-agent/main/install.${extension}`
      for (const ghProxy of ['', 'https://proxy.example.com/']) {
        const options = { targetOs, ghProxy, instance: 'edge', serverId: 'srv-123' }
        const command = build({ ...options, host: panel })
        const fallback = build({ ...options, host: '  ' })
        assert.ok(command.includes(`'${panel}/install-agent.${extension}'`))
        assert.ok(command.includes(`${panel}/update`))
        assert.ok(command.includes('-instance=edge'))
        assert.ok(fallback.includes(`'${ghProxy}${upstream}'`))
        for (const cmd of [command, fallback]) {
          assert.equal(cmd.includes(`--install-ghproxy='${ghProxy}'`), Boolean(ghProxy))
        }
        const uninstall = buildUninstallCommand({ ...options, host: panel })
        assert.ok(uninstall.includes(`'${ghProxy}${upstream}'`))
        assert.ok(uninstall.includes('uninstall -instance=edge'))
      }
    })
  }

  test(`${build.name} keeps the panel bootstrap inside the cfsm wrapper`, () => {
    const command = build({ host: 'https://monitor.example.com', installMode: 'cfsm-user' })
    assert.match(command, /runuser -u cfsm .*curl -fsSL 'https:\/\/monitor\.example\.com\/install-agent\.sh'/)
  })
}

test('Docker installs use the requested image and skip the bootstrap', () => {
  const command = buildCustomInstallCommand({
    targetOs: 'docker', host: 'https://monitor.example.com', version: 'v1', ghProxy: 'https://proxy.example.com/'
  })
  assert.ok(command.startsWith('docker run '))
  assert.ok(command.includes("WORKER_URL='https://monitor.example.com/update'"))
  assert.ok(command.endsWith('ghcr.io/huilang-me/cfsm-agent:v1'))
  assert.doesNotMatch(command, /install-agent|install-ghproxy/)
})

test('multi-FQDN DDNS helpers validate, deduplicate and convert A/AAAA checkbox flags', () => {
  assert.equal(isValidFqdn('jp.example.com'), true)
  assert.equal(isValidFqdn('a.b-1.example.com.'), true)
  assert.equal(isValidFqdn('localhost'), false)
  assert.equal(isValidFqdn('-bad.example.com'), false)
  assert.equal(isValidFqdn('bad space.example.com'), false)

  assert.deepEqual(
    parseDdnsDomains('JP.example.com, jp2.example.com.\njp.example.com; edge.example.com'),
    ['jp.example.com', 'jp2.example.com', 'edge.example.com']
  )
  assert.deepEqual(
    parseDdnsDomains(['a.example.com, b.example.com', 'A.example.com']),
    ['a.example.com', 'b.example.com']
  )

  assert.deepEqual(ddnsRecordTypesToFlags('both'), { a: true, aaaa: true })
  assert.deepEqual(ddnsRecordTypesToFlags('A,AAAA'), { a: true, aaaa: true })
  assert.deepEqual(ddnsRecordTypesToFlags('A'), { a: true, aaaa: false })
  assert.deepEqual(ddnsRecordTypesToFlags('AAAA'), { a: false, aaaa: true })
  assert.deepEqual(ddnsRecordTypesToFlags(''), { a: true, aaaa: true })

  assert.equal(ddnsFlagsToRecordTypes({ a: true, aaaa: true }), 'both')
  assert.equal(ddnsFlagsToRecordTypes({ a: true, aaaa: false }), 'A')
  assert.equal(ddnsFlagsToRecordTypes({ a: false, aaaa: true }), 'AAAA')
  assert.equal(ddnsFlagsToRecordTypes({ a: false, aaaa: false }), '')
})

test('buildCloudflareTokenTemplateUrl generates official CFSM preset with six scopes', () => {
  const genericUrl = buildCloudflareTokenTemplateUrl({ tokenType: 'user' })
  const parsedGeneric = new URL(genericUrl)
  assert.equal(parsedGeneric.origin, 'https://dash.cloudflare.com')
  assert.equal(parsedGeneric.pathname, '/profile/api-tokens')
  assert.equal(parsedGeneric.searchParams.get('name'), 'CFSMX')
  assert.equal(parsedGeneric.searchParams.get('accountId'), '*')
  assert.equal(parsedGeneric.searchParams.get('zoneId'), 'all')
  const perms = JSON.parse(parsedGeneric.searchParams.get('permissionGroupKeys'))
  assert.deepEqual(perms, [
    { key: 'zone', type: 'read' },
    { key: 'account_analytics', type: 'read' },
    { key: 'dns', type: 'edit' },
    { key: 'turnstile', type: 'edit' },
    { key: 'zone_waf', type: 'edit' },
    { key: 'workers_routes', type: 'edit' }
  ])

  const scopedUrl = buildCloudflareTokenTemplateUrl({ tokenType: 'user', accountId: 'a1b2'.repeat(8) })
  assert.match(scopedUrl, /&accountId=%2A&zoneId=all&name=CFSMX$/)
  const account = new URL(buildCloudflareTokenTemplateUrl())
  assert.equal(account.origin, parsedGeneric.origin)
  assert.match(account.search, /^\?to=\/:account\/api-tokens&permissionGroupKeys=/)
  assert.equal(account.searchParams.has('accountId'), false)
  assert.equal(account.searchParams.has('zoneId'), false)
  assert.deepEqual(JSON.parse(account.searchParams.get('permissionGroupKeys')), perms)

  assert.equal(
    buildCloudflareTurnstileDashboardUrl('a1b2'.repeat(8)),
    `https://dash.cloudflare.com/${'a1b2'.repeat(8)}/turnstile`
  )
  assert.equal(
    buildCloudflareTurnstileDashboardUrl('bad-id'),
    'https://dash.cloudflare.com/?to=/:account/turnstile'
  )
})

test('buildAdminRouteQuery keeps URL tab/section canonical across admin navigation and reloads', () => {
  // Switching from ping -> cloudflare updates section cleanly so Cmd+R stays on cloudflare
  const fromPingToCf = buildAdminRouteQuery(
    { tab: 'settings', section: 'ping' },
    { tab: 'settings', section: 'cloudflare', apiIndex: 0 }
  )
  assert.deepEqual(fromPingToCf, { tab: 'settings', section: 'cloudflare' })
  assert.equal(areAdminRouteQueriesEqual({ tab: 'settings', section: 'ping' }, fromPingToCf), false)
  assert.equal(areAdminRouteQueriesEqual({ tab: 'settings', section: 'cloudflare' }, fromPingToCf), true)

  // Leaving settings strips stale section param
  const toServers = buildAdminRouteQuery(
    { tab: 'settings', section: 'cloudflare' },
    { tab: 'servers', section: 'cloudflare', apiIndex: 0 }
  )
  assert.deepEqual(toServers, { tab: 'servers' })

  // Deep-link edit param is preserved on servers tab, dropped on non-servers tabs
  assert.deepEqual(
    buildAdminRouteQuery({ edit: 'srv-1' }, { tab: 'servers', apiIndex: 1 }),
    { tab: 'servers', edit: 'srv-1', apiIndex: '1' }
  )
  assert.deepEqual(
    buildAdminRouteQuery({ edit: 'srv-1' }, { tab: 'apiMcp', apiIndex: 0 }),
    { tab: 'apiMcp' }
  )
})

test('shouldRequireVisitorTurnstile clears gate immediately when navigating from / to /admin', () => {
  // On visitor route with global Turnstile on and unverified: gate is shown
  assert.equal(
    shouldRequireVisitorTurnstile({
      configLoaded: true,
      turnstileEnabled: true,
      turnstileVerified: false,
      isAdminRoute: false,
      isPublicSite: true,
      isLoggedIn: false
    }),
    true
  )
  // Clicking Admin Panel navigates to /admin: gate MUST immediately clear so AdminLoginView renders
  assert.equal(
    shouldRequireVisitorTurnstile({
      configLoaded: true,
      turnstileEnabled: true,
      turnstileVerified: false,
      isAdminRoute: true,
      isPublicSite: true,
      isLoggedIn: false
    }),
    false
  )
  // Once verified (including authenticated admin session), visitor route no longer gates
  assert.equal(
    shouldRequireVisitorTurnstile({
      configLoaded: true,
      turnstileEnabled: true,
      turnstileVerified: true,
      isAdminRoute: false,
      isPublicSite: true,
      isLoggedIn: true
    }),
    false
  )
  // Private unauthenticated site redirects to /admin without flashing visitor gate
  assert.equal(
    shouldRequireVisitorTurnstile({
      configLoaded: true,
      turnstileEnabled: true,
      turnstileVerified: false,
      isAdminRoute: false,
      isPublicSite: false,
      isLoggedIn: false
    }),
    false
  )
})

test('isChunkLoadError identifies stale Vite/ESM chunk load failures without false positives', () => {
  assert.equal(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://example.com/assets/AdminLoginView-old.js')), true)
  assert.equal(isChunkLoadError(new Error('Importing a module script failed.')), true)
  assert.equal(isChunkLoadError(new Error('Unable to preload CSS for /assets/index.css')), true)
  assert.equal(isChunkLoadError(new Error('Cannot read properties of undefined')), false)
})

test('isNarrowViewport & shouldOpenEditInNewTab enforce modal-first on desktop and new-tab on narrow/touch screens', () => {
  assert.equal(NARROW_VIEWPORT_BREAKPOINT_PX, 768)
  assert.equal(isNarrowViewport(null), false)
  assert.equal(shouldOpenEditInNewTab(null), false)

  // Desktop wide screen with fine pointer -> modal in-place (false)
  const desktopWin = {
    innerWidth: 1440,
    matchMedia: () => ({ matches: false })
  }
  assert.equal(isNarrowViewport(desktopWin), false)
  assert.equal(shouldOpenEditInNewTab(desktopWin), false)

  // Boundary 768px desktop -> modal in-place (false)
  const boundaryWin = {
    innerWidth: 768,
    matchMedia: () => ({ matches: false })
  }
  assert.equal(isNarrowViewport(boundaryWin), false)

  // Narrow viewport (< 768px) -> open new tab (true)
  const narrowWin = {
    innerWidth: 767,
    matchMedia: () => ({ matches: false })
  }
  assert.equal(isNarrowViewport(narrowWin), true)
  assert.equal(shouldOpenEditInNewTab(narrowWin), true)

  // Coarse pointer (touch tablet even >= 768px) -> open new tab (true)
  const touchWin = {
    innerWidth: 1024,
    matchMedia: (q) => ({ matches: q === '(pointer: coarse)' })
  }
  assert.equal(isNarrowViewport(touchWin), true)
  assert.equal(shouldOpenEditInNewTab(touchWin), true)

  // openUrlInNewTab uses strict noopener,noreferrer
  const openedCalls = []
  const mockWin = {
    open: (url, target, features) => openedCalls.push({ url, target, features })
  }
  assert.equal(openUrlInNewTab('/admin#/admin?edit=srv-1', mockWin), true)
  assert.deepEqual(openedCalls, [{
    url: '/admin#/admin?edit=srv-1',
    target: '_blank',
    features: 'noopener,noreferrer'
  }])
  assert.equal(openUrlInNewTab('', mockWin), false)
})

test('mergeAdminServerFields overlays authoritative private admin fields while preserving live telemetry', () => {
  const live = {
    id: 'srv-jp-1',
    _key: '0:srv-jp-1',
    name: 'Public Name',
    cpu: 24.5,
    net_in_speed: 102400,
    is_hidden: 0
  }
  const adminSrv = {
    id: 'srv-jp-1',
    name: 'Admin Name',
    is_hidden: 1,
    traffic_overage_action: 'throttle',
    traffic_throttle_kbps: 2048,
    custom_ct: '203.0.113.10:443',
    ddns: { enabled: true, domain: 'jp1.example.com', record_types: 'both' },
    asset_meta: { provider: 'ExampleCloud', ssh_host: '198.51.100.12' }
  }
  const merged = mergeAdminServerFields(live, adminSrv, { apiIndex: 0, key: '0:srv-jp-1' })
  assert.equal(merged.name, 'Admin Name')
  assert.equal(merged.cpu, 24.5)
  assert.equal(merged.net_in_speed, 102400)
  assert.equal(merged.is_hidden, 1)
  assert.equal(merged.traffic_overage_action, 'throttle')
  assert.equal(merged.traffic_throttle_kbps, 2048)
  assert.equal(merged.custom_ct, '203.0.113.10:443')
  assert.equal(merged.ddns.domain, 'jp1.example.com')
  assert.equal(merged.asset_meta.provider, 'ExampleCloud')
  assert.equal(merged._adminHydrated, true)
})

test('formatAgentVersion avoids double-v prefix and computeBinarySpeedAxis produces clean 1024-step ticks', () => {
  assert.equal(formatAgentVersion('v1.1.5'), 'v1.1.5')
  assert.equal(formatAgentVersion('vv1.1.5'), 'v1.1.5')
  assert.equal(formatAgentVersion('1.2.0'), 'v1.2.0')
  assert.equal(formatAgentVersion(''), '')

  // ~600 KB/s peak -> 1024 KB/s (1 MB/s) max with clean 256 KB/s interval (never 98/195/293 KB/s)
  const axis600k = computeBinarySpeedAxis([100 * 1024, 600 * 1024])
  assert.equal(axis600k.max, 1024 * 1024)
  assert.equal(axis600k.interval, 256 * 1024)

  // ~200 KB/s peak -> 256 KB/s max with 64 KB/s interval
  const axis200k = computeBinarySpeedAxis([200 * 1024])
  assert.equal(axis200k.max, 256 * 1024)
  assert.equal(axis200k.interval, 64 * 1024)

  // Zero data -> 4 KB/s max, 1 KB/s interval
  const axisZero = computeBinarySpeedAxis([0, null])
  assert.equal(axisZero.max, 4096)
  assert.equal(axisZero.interval, 1024)
})

test('BILLING_CYCLES and normalizeBillingCycle match CFSM canonical schema values and handle legacy aliases', () => {
  const canonicalValues = BILLING_CYCLES.map(b => b.value)
  assert.deepEqual(canonicalValues, ['month', 'quarter', 'half_year', 'year', 'two_years', 'three_years', 'four_years', 'five_years'])

  // Real backend values map identically and exist in BILLING_CYCLES so select is never blank
  assert.equal(normalizeBillingCycle('year'), 'year')
  assert.equal(normalizeBillingCycle('month'), 'month')
  assert.equal(normalizeBillingCycle('quarter'), 'quarter')
  assert.equal(normalizeBillingCycle('half_year'), 'half_year')
  assert.equal(normalizeBillingCycle('three_years'), 'three_years')

  // Legacy aliases map cleanly onto canonical backend values
  assert.equal(normalizeBillingCycle('yearly'), 'year')
  assert.equal(normalizeBillingCycle('monthly'), 'month')
  assert.equal(normalizeBillingCycle('quarterly'), 'quarter')
  assert.equal(normalizeBillingCycle('semi_annual'), 'half_year')
  assert.equal(normalizeBillingCycle(''), 'month')
  assert.equal(normalizeBillingCycle(null), 'month')
})

test('mergeAdminServerFields passes through full protocol diagnostics, agent config, and custom probes', () => {
  const live = {
    id: 'srv-edge-1',
    _key: '0:srv-edge-1',
    name: 'Edge Public',
    cpu: 18.2,
    ip_v4_address: '198.51.100.22'
  }
  const adminSrv = {
    id: 'srv-edge-1',
    name: 'Edge Tokyo',
    note: 'Primary relay',
    is_hidden: 1,
    auto_update: 1,
    auto_renewal: 1,
    offline_notify_disabled: 1,
    collect_interval: 5,
    report_interval: 60,
    wss_report_interval: 2,
    connection_mode: 'auto',
    ping_mode: 'icmp',
    interface: 'ens3',
    rx_correction: 12.5,
    tx_correction: 4.2,
    traffic_overage_action: 'throttle',
    traffic_throttle_kbps: 4096,
    custom_ct: '203.0.113.1:443',
    custom_cu: '203.0.113.2:443',
    custom_cm: '203.0.113.3:443',
    custom_bd: '203.0.113.4:443',
    node_1: '192.0.2.10:80',
    node_2: '192.0.2.11:80',
    node_3: '192.0.2.12:80',
    node_4: '192.0.2.13:80',
    protocol_status: {
      configured_mode: 'auto',
      effective_mode: 'http',
      observed_protocol: 'http',
      last_fallback_reason: 'ws_handshake_timeout'
    },
    ddns: {
      enabled: true,
      domain: 'edge1.example.com,edge2.example.com',
      record_types: 'both',
      proxied: false,
      ttl: 60,
      last_synced_ipv4: '198.51.100.21',
      ip_drifted: true
    },
    asset_meta: {
      provider: 'ExampleCloud',
      instance_id: 'i-demo-001',
      ssh_host: '198.51.100.22',
      ssh_user: 'ops',
      ssh_port: 2222,
      panel_url: 'https://panel.example.com/vm/1',
      renewal_url: 'https://billing.example.com/renew/1'
    }
  }

  const merged = mergeAdminServerFields(live, adminSrv, { apiIndex: 0 })
  assert.equal(merged.configured_mode, 'auto')
  assert.equal(merged.effective_mode, 'http')
  assert.equal(merged.observed_protocol, 'http')
  assert.equal(merged.last_fallback_reason, 'ws_handshake_timeout')
  assert.equal(merged.note, 'Primary relay')
  assert.equal(merged.collect_interval, 5)
  assert.equal(merged.report_interval, 60)
  assert.equal(merged.wss_report_interval, 2)
  assert.equal(merged.connection_mode, 'auto')
  assert.equal(merged.ping_mode, 'icmp')
  assert.equal(merged.interface, 'ens3')
  assert.equal(merged.rx_correction, 12.5)
  assert.equal(merged.tx_correction, 4.2)
  assert.equal(merged.auto_update, 1)
  assert.equal(merged.auto_renewal, 1)
  assert.equal(merged.offline_notify_disabled, 1)
  assert.equal(merged.node_4, '192.0.2.13:80')
  assert.equal(merged.ip_v4_address, '198.51.100.22')
  assert.equal(merged._adminHydrated, true)

  // Also works when live is absent (offline / admin-only record)
  const adminOnly = mergeAdminServerFields(null, adminSrv, { apiIndex: 0 })
  assert.equal(adminOnly.configured_mode, 'auto')
  assert.equal(adminOnly.effective_mode, 'http')
  assert.equal(adminOnly.observed_protocol, 'http')
  assert.equal(adminOnly.last_fallback_reason, 'ws_handshake_timeout')
  assert.equal(adminOnly._adminHydrated, true)
})

test('hydrateAdminServerForEdit returns merged admin fields plus apiSecret and globalDdnsEnabled', async () => {
  const missing = await hydrateAdminServerForEdit(null, 0)
  assert.equal(missing.error, 'Missing server id')
  assert.equal(missing.apiSecret, '')
  assert.equal(missing.globalDdnsEnabled, false)

  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || '{}')
    if (body.action === 'list') {
      return new Response(JSON.stringify({
        servers: [{
          id: 'srv-hyd-1',
          name: 'Hydrated Node',
          is_hidden: 1,
          configured_mode: 'auto',
          effective_mode: 'ws',
          observed_protocol: 'ws',
          ddns: { enabled: true, domain: 'hyd.example.com', record_types: 'both' }
        }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (body.action === 'get_settings') {
      return new Response(JSON.stringify({
        api_secret: 'demo_secret_placeholder',
        settings: {
          cf_dns_enabled: 'true',
          ua: 'cfsm-custom'
        }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify({ error: 'unexpected' }), { status: 400 })
  }

  try {
    const res = await hydrateAdminServerForEdit({ id: 'srv-hyd-1', cpu: 42.1 }, 0)
    assert.equal(res.error, '')
    assert.equal(res.apiSecret, 'demo_secret_placeholder')
    assert.equal(res.globalDdnsEnabled, true)
    assert.equal(res.settings.ua, 'cfsm-custom')
    assert.equal(res.server._adminHydrated, true)
    assert.equal(res.server.cpu, 42.1)
    assert.equal(res.server.effective_mode, 'ws')
    assert.equal(res.server.ddns.domain, 'hyd.example.com')
  } finally {
    globalThis.fetch = origFetch
  }
})

test('toSafeHttpUrl blocks non-http(s) links and buildAssetSshCommand builds safe copyable SSH commands', () => {
  assert.equal(toSafeHttpUrl('https://panel.example.com/vm/1'), 'https://panel.example.com/vm/1')
  assert.equal(toSafeHttpUrl('http://192.0.2.10:8080/login'), 'http://192.0.2.10:8080/login')
  assert.equal(toSafeHttpUrl('javascript:alert(1)'), '')
  assert.equal(toSafeHttpUrl('data:text/html,boom'), '')
  assert.equal(toSafeHttpUrl('ftp://files.example.com'), '')
  assert.equal(toSafeHttpUrl('not a url'), '')

  assert.equal(
    buildAssetSshCommand({ ssh_host: '198.51.100.12', ssh_user: 'root', ssh_port: 22 }),
    'ssh root@198.51.100.12'
  )
  assert.equal(
    buildAssetSshCommand({ ssh_host: '198.51.100.12', ssh_user: 'ops', ssh_port: 2222 }),
    'ssh ops@198.51.100.12 -p 2222'
  )
  assert.equal(
    buildAssetSshCommand({ ssh_host: '198.51.100.12' }),
    'ssh 198.51.100.12'
  )
  assert.equal(
    buildAssetSshCommand({ ssh_alias: 'jp-edge-1' }),
    'ssh jp-edge-1'
  )
  assert.equal(buildAssetSshCommand({}), '')
})
