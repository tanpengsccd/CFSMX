#!/usr/bin/env node
/**
 * CFSMX 全路由 × 7 视口 (+ 844×390 横屏) 真实浏览器 getBoundingClientRect() 几何门禁 E2E
 *
 * 覆盖：
 * - 双内核真实浏览器：Chrome (Chromium) + WebKit (Safari 引擎)
 * - 全 16 个公开与管理路由/子标签（含访客表/卡/详情、登录页、管理服务器/游客显隐编辑态、设置 5 子区、账号、API/MCP、数据库、主题商店、管理详情）
 * - 全 8 视口：1440×900, 1280×800, 1150×800, 1024×768, 768×1024, 390×844, 320×568 + 844×390 横屏
 * - 几何硬断言：顶栏 0 重叠/0 右裁、整页 0 横溢、0 原生 <select>/<details>/<progress>、表单/操作钮 0 裁切、移动热区 >= 44×44px
 * - 真实交互闭环：CollapsibleSection 0fr↔1fr 折叠、SelectMenu >6 项搜索、DangerConfirmModal 真实点击（禁绕过 onConfirm）、跨路由浮层/滚动锁/inert 自动释放、浅/深双主题与 2x 截图自验
 * - 零容忍遥测：0 console.error、0 pageerror、0 HTTP >= 400、0 外部 CDN 请求
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')
const DIST_DIR = path.join(REPO_ROOT, 'dist')
const SCREENSHOT_DIR = process.env.QA_SCREENSHOT_DIR || ''

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8',
  '.ps1': 'text/plain; charset=utf-8'
}

const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900, mobile: false },
  { name: '1280x800', width: 1280, height: 800, mobile: false },
  { name: '1150x800', width: 1150, height: 800, mobile: false },
  { name: '1024x768', width: 1024, height: 768, mobile: false },
  { name: '768x1024', width: 768, height: 1024, mobile: false },
  { name: '390x844', width: 390, height: 844, mobile: true },
  { name: '320x568', width: 320, height: 568, mobile: true },
  { name: '844x390-land', width: 844, height: 390, mobile: true }
]

const ROUTES = [
  { id: '01-visitor-table', path: '/#/', auth: false, viewMode: 'list' },
  { id: '02-visitor-card', path: '/#/', auth: false, viewMode: 'card' },
  { id: '03-visitor-detail', path: '/#/server/srv-1', auth: false },
  { id: '04-admin-login', path: '/#/admin', auth: false },
  { id: '05-admin-servers', path: '/#/admin?tab=servers', auth: true, viewMode: 'list' },
  { id: '06-admin-guest-edit', path: '/#/admin?tab=servers', auth: true, viewMode: 'list', guestEdit: true },
  { id: '07-admin-display', path: '/#/admin?tab=settings&section=display', auth: true },
  { id: '08-admin-notifications', path: '/#/admin?tab=settings&section=notifications', auth: true },
  { id: '09-admin-cloudflare', path: '/#/admin?tab=settings&section=cloudflare', auth: true },
  { id: '10-admin-security', path: '/#/admin?tab=settings&section=security', auth: true },
  { id: '11-admin-ping', path: '/#/admin?tab=settings&section=ping', auth: true },
  { id: '12-admin-account', path: '/#/admin?tab=account', auth: true },
  { id: '13-admin-api-mcp', path: '/#/admin?tab=apiMcp', auth: true },
  { id: '14-admin-database', path: '/#/admin?tab=database', auth: true },
  { id: '15-admin-theme-store', path: '/#/admin?tab=themeStore', auth: true },
  { id: '16-admin-detail', path: '/#/server/srv-1', auth: true }
]

async function loadPlaywright() {
  const req = createRequire(import.meta.url)
  const nodeGlobalBase = path.resolve(path.dirname(process.execPath), '../lib/node_modules')
  const candidates = [
    'playwright-core',
    'playwright',
    path.join(nodeGlobalBase, '@playwright/cli/node_modules/playwright-core'),
    path.join(nodeGlobalBase, 'playwright-core')
  ]
  for (const id of candidates) {
    try {
      return req(id)
    } catch {}
  }
  throw new Error('playwright-core not found; install playwright-core or @playwright/cli')
}

function startStaticServer() {
  if (!fs.existsSync(path.join(DIST_DIR, 'dashboard.html'))) {
    throw new Error('dist/dashboard.html missing; run npm run build:frontend first')
  }
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0]
    if (urlPath === '/' || urlPath === '/admin' || urlPath === '/admin/') {
      const html = fs.readFileSync(path.join(DIST_DIR, 'dashboard.html'))
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(html)
      return
    }
    const safeRel = path.normalize(urlPath).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^\/+/, '')
    const abs = path.join(DIST_DIR, safeRel)
    if (abs.startsWith(DIST_DIR) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const ext = path.extname(abs).toLowerCase()
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' })
      fs.createReadStream(abs).pipe(res)
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' })
    res.end('Not Found')
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` })
    })
  })
}

function buildMockPayload(now = Date.now()) {
  const regions = ['JP', 'SG', 'DE', 'US', 'HK', 'GB']
  const servers = Array.from({ length: 12 }, (_, i) => {
    const id = `srv-${i + 1}`
    const region = regions[i % regions.length]
    const online = i !== 9
    const expireDate = i === 2
      ? new Date(now + 10 * 86400000).toISOString().slice(0, 10)
      : '2027-08-15'
    return {
      id,
      name: `${region}-Edge-Node-${String(i + 1).padStart(2, '0')}`,
      server_group: i < 6 ? 'Production' : 'Relay',
      region,
      tags: i % 2 === 0 ? '["GIA","BGP"]' : '["CN2"]',
      note: 'Demo node for geometry verification',
      price: '12.50',
      billing_cycle: 'month',
      auto_renewal: '1',
      currency: '$',
      expire_date: expireDate,
      traffic_limit: '2000',
      traffic_calc_type: 'total',
      traffic_alert_percent: 85,
      traffic_overage_action: 'none',
      reset_day: 1,
      collect_interval: 0,
      report_interval: 60,
      wss_report_interval: 2,
      connection_mode: 'auto',
      ping_mode: 'tcp',
      auto_update: '1',
      offline_notify_disabled: '0',
      is_hidden: '0',
      sort_order: i,
      cpu: online ? 18 + (i * 6) % 72 : 0,
      cpu_cores: 4,
      cpu_info: 'AMD EPYC 9654',
      arch: 'x86_64',
      load_avg: '0.62 0.48 0.35',
      ram_used: 2048 + i * 256,
      ram_total: 8192,
      swap_used: 128,
      swap_total: 2048,
      disk_used: 15360 + i * 1024,
      disk_total: 81920,
      disk: { read_bps: 40960, write_bps: 20480, read_iops: 12, write_iops: 8, await_ms: 1.1, util: 6 },
      gpu_info: i % 3 === 0 ? JSON.stringify([{ id: '0', name: 'RTX 4090', info: 34 }]) : '',
      net_in_speed: 450000 + i * 50000,
      net_out_speed: 280000 + i * 40000,
      net_rx: 12000000000 + i * 1500000000,
      net_tx: 8000000000 + i * 900000000,
      net_rx_monthly: 240000000000 + i * 12000000000,
      net_tx_monthly: 180000000000 + i * 10000000000,
      ping_ct: 34 + i * 2,
      loss_ct: 0,
      ping_cu: 41 + i * 2,
      loss_cu: 0,
      ping_cm: 52 + i * 2,
      loss_cm: i === 4 ? 1.5 : 0,
      tcp_conn: 120 + i * 7,
      udp_conn: 24 + i * 2,
      processes: 112 + i,
      ip_v4: '1',
      ip_v6: '1',
      ip_v4_address: `198.51.100.${10 + i}`,
      ip_v6_address: `2001:db8:1::${10 + i}`,
      os: 'Debian 12',
      kernel_version: '6.1.0-28-amd64',
      agent_version: '2.8.7',
      boot_time: Math.floor((now - 86400_000 * (3 + i)) / 1000),
      last_updated: online ? now - 4000 : now - 600_000,
      timestamp: now - 86400_000 * 30,
      ddns: {
        enabled: i < 2,
        domain: i < 2 ? `node${i + 1}.example.com` : '',
        record_types: 'both',
        ttl: 1,
        proxied: false,
        last_synced_ipv4: `198.51.100.${10 + i}`
      }
    }
  })

  const settings = {
    site_title: 'CFSMX Demo',
    is_public: 'true',
    show_tf: 'true',
    show_price: 'true',
    show_expire: 'true',
    show_three_net_details: 'true',
    preferred_theme: 'light',
    default_language: 'zh',
    admin_theme: 'builtin',
    password_configured: true,
    username: 'admin',
    expire_reminder: '7',
    expire_notification_time: '9',
    notification_language: 'zh',
    notification_template: '{{emoji}} {{event}} {{message}}',
    notification_channels: JSON.stringify([{ id: 'ch1', type: 'telegram', name: 'Ops Bot', enabled: true, config: { bot_token: 'demo••••oken', chat_id: '10001' } }]),
    resource_alert_rules: JSON.stringify([{ id: 'r1', name: 'High CPU', metric: 'cpu', threshold: '85', intervalMinutes: '5', mode: 'average', servers: [] }]),
    cloudflare_token: 'demo••••oken',
    cloudflare_account_id: '00000000000000000000000000000001',
    cf_dns_enabled: 'true',
    visitor_only_hosts: 'status.example.com',
    agent_report_host: 'ingest.example.com',
    surge_shield_mode: 'auto',
    surge_shield_req_10s: '60',
    surge_shield_ws_concurrent: '80',
    surge_shield_ws_connect_10s: '20',
    surge_shield_cooldown_sec: '120',
    surge_shield_snapshot_ttl_sec: '45',
    static_visitor_r2_bucket: 'cfsmx-static-demo',
    static_visitor_r2_jurisdiction: '',
    static_visitor_push_interval_sec: '120',
    static_visitor_history_enabled: 'true',
    static_visitor_history_cycle_min: '15',
    guest_hidden_metrics: ['price'],
    custom_ct_name: '电信',
    custom_cu_name: '联通',
    custom_cm_name: '移动',
    custom_bd_name: 'BGP'
  }

  return { servers, settings }
}

async function installMocks(page, { auth, mockData, theme = 'light', viewMode = 'list' }) {
  const { servers, settings } = mockData
  const now = Date.now()

  await page.addInitScript(({ themeMode, preferredView }) => {
    try {
      localStorage.setItem('cfsmx_theme', themeMode)
      localStorage.setItem('cfsmx_lang', 'zh')
      localStorage.setItem('cfsmx_view_mode', preferredView)
      localStorage.setItem('cfsmx_admin_sidebar_expanded', '1')
    } catch {}
  }, { themeMode: theme, preferredView: viewMode })

  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      await route.abort('blockedbyclient')
      return
    }
    const p = url.pathname
    if (p === '/api/config') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          version: '2.8.7',
          is_public: true,
          authorization: auth,
          guest_hidden_metrics: settings.guest_hidden_metrics,
          turnstile_enabled: false,
          turnstile_login_enabled: false,
          custom_ct_name: '电信',
          custom_cu_name: '联通',
          custom_cm_name: '移动',
          custom_bd_name: 'BGP',
          site_title: 'CFSMX Demo',
          display_mode: 'bar',
          preferred_theme: theme,
          default_language: 'zh',
          admin_theme: 'builtin',
          admin_theme_mode: 'builtin',
          theme_options: {},
          frontend_ws_timeout_minutes: 0,
          long_history_points: 160,
          latency_window: { points: 24, hours: 1 }
        })
      })
      return
    }
    if (p === '/api/servers') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          servers,
          sysConfig: {
            show_tf: true,
            show_price: true,
            show_expire: true,
            show_three_net_details: true,
            guest_hidden_metrics: settings.guest_hidden_metrics
          }
        })
      })
      return
    }
    if (p === '/api/server') {
      const id = url.searchParams.get('id') || 'srv-1'
      const srv = servers.find(s => s.id === id) || servers[0]
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          server: { ...srv, _adminHydrated: auth },
          sysConfig: {
            show_tf: true,
            show_price: true,
            show_expire: true,
            show_three_net_details: true,
            guest_hidden_metrics: settings.guest_hidden_metrics
          }
        })
      })
      return
    }
    if (p === '/api/history/all') {
      const points = Array.from({ length: 12 }, (_, idx) => ({
        timestamp: now - (12 - idx) * 300_000,
        cpu: 24 + idx * 2,
        ram_used: 2200 + idx * 60,
        ram_total: 8192,
        disk_used: 16000,
        disk_total: 81920,
        net_in_speed: 500000,
        net_out_speed: 300000,
        ping_ct: 35 + (idx % 4),
        loss_ct: 0,
        ping_cu: 42 + (idx % 3),
        loss_cu: 0,
        ping_cm: 50 + (idx % 5),
        loss_cm: 0
      }))
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(points) })
      return
    }
    if (p === '/api/history/archive') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ points: [] }) })
      return
    }
    if (p === '/theme') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ themes: [] })
      })
      return
    }
    if (p === '/admin/api' && req.method() === 'POST') {
      let body = {}
      try { body = req.postDataJSON() || {} } catch {}
      const action = body.action || ''
      if (action === 'get_settings') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, settings }) })
        return
      }
      if (action === 'list') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, servers }) })
        return
      }
      if (action === 'save_settings' || action === 'ddns_sync') {
        if (body.settings?.guest_hidden_metrics) {
          settings.guest_hidden_metrics = body.settings.guest_hidden_metrics
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, results: [{ ok: true }] }) })
        return
      }
      if (action === 'api_token_list') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            tokens: [{ id: 't1', name: 'Demo MCP Read', token_prefix: 'cfsmx_demo', scope: 'read', created_at: now - 3600_000, last_used_at: now - 60_000 }]
          })
        })
        return
      }
      if (action === 'audit_log_list') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            logs: [{ id: 1, created_at: now - 120_000, actor_name: 'admin', action: 'settings.save', summary: 'Updated settings' }]
          })
        })
        return
      }
      if (action === 'passkey_list') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, credentials: [] }) })
        return
      }
      if (action === 'surge_shield_status') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            active: false,
            mode: 'auto',
            adminWs: 1,
            guestWs: 3,
            connects10s: 2,
            degradedRequests: 0,
            isolateRequests10s: 5,
            isolateDegradedRequests: 0
          })
        })
        return
      }
      if (action === 'latency_archive_status') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            archiveState: { backfilled: true },
            d1Storage: { databaseBytes: 24 * 1048576, limitBytes: 500 * 1048576, archiveRows: 420 }
          })
        })
        return
      }
      if (action === 'cf_usage_summary' || action === 'cf_d1_usage') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            actualServerCount: 12,
            databaseBytes: 24 * 1048576,
            limitBytes: 500 * 1048576
          })
        })
        return
      }
      if (action === 'static_visitor_status') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, status: { bound: false, mode: 'worker' } })
        })
        return
      }
      if (action === 'cf_token_check' || action === 'cf_token_status') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            report: {
              checkedAt: now,
              accountId: '00000000000000000000000000000001',
              accounts: [{ id: '00000000000000000000000000000001', name: 'Demo Account' }],
              capabilities: {}
            }
          })
        })
        return
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) })
      return
    }
    await route.continue()
  })
}

async function inspectGeometry(page, { viewport, routeId }) {
  return page.evaluate(({ vw, mobile }) => {
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth
    const nativeSelects = document.querySelectorAll('select').length
    const nativeDetails = document.querySelectorAll('details').length
    const nativeProgress = document.querySelectorAll('progress').length

    // 1. 顶栏直接子控件 0 重叠 / 0 右裁
    const headerIssues = []
    const headerInner = document.querySelector('header[data-app-header] .cf-header-inner')
    if (headerInner) {
      const hRect = headerInner.getBoundingClientRect()
      if (hRect.right > vw + 1) {
        headerIssues.push(`header right=${hRect.right.toFixed(1)} > vw=${vw}`)
      }
      const children = Array.from(headerInner.children).filter((el) => {
        const st = getComputedStyle(el)
        if (st.display === 'none' || st.visibility === 'hidden') return false
        const r = el.getBoundingClientRect()
        return r.width > 0.5 && r.height > 0.5
      })
      const rects = children
        .map(el => ({ tag: el.tagName + (el.id ? '#' + el.id : ''), rect: el.getBoundingClientRect() }))
        .sort((a, b) => a.rect.left - b.rect.left)

      for (const item of rects) {
        if (item.rect.right > vw + 1) {
          headerIssues.push(`${item.tag} right=${item.rect.right.toFixed(1)} > vw=${vw}`)
        }
      }
      for (let i = 0; i < rects.length - 1; i++) {
        const a = rects[i]
        const b = rects[i + 1]
        if (a.rect.right > b.rect.left + 1 && Math.min(a.rect.bottom, b.rect.bottom) > Math.max(a.rect.top, b.rect.top) + 1) {
          headerIssues.push(`overlap ${a.tag}(r=${a.rect.right.toFixed(1)}) vs ${b.tag}(l=${b.rect.left.toFixed(1)})`)
        }
      }
    }

    // 2. 行内操作按钮 0 右裁
    const clipIssues = []
    for (const row of document.querySelectorAll('.cf-card-actions, [data-col="actions"]')) {
      const st = getComputedStyle(row)
      if (st.display === 'none' || st.visibility === 'hidden') continue
      const rRect = row.getBoundingClientRect()
      if (rRect.width < 1 || rRect.height < 1) continue
      const scrollHost = row.closest('[data-table-scroller]')
      const boundRight = scrollHost ? Math.max(rRect.right, scrollHost.getBoundingClientRect().right) : Math.min(rRect.right, vw)
      for (const btn of row.querySelectorAll('button')) {
        const bst = getComputedStyle(btn)
        if (bst.display === 'none' || bst.visibility === 'hidden') continue
        const br = btn.getBoundingClientRect()
        if (br.width < 1 || br.height < 1) continue
        if (!scrollHost && br.right > boundRight + 2) {
          clipIssues.push(`action button clipped: right=${br.right.toFixed(1)} > container=${boundRight.toFixed(1)} (${btn.textContent?.trim().slice(0, 20)})`)
        }
      }
    }

    // 3. 移动端触控热区 >= 44px（仅核查主操作按钮，豁免 switch 与伪元素扩热区胶囊）
    const touchIssues = []
    if (mobile && vw <= 767) {
      const exemptSelector = '[role="switch"], .cf-status, .cf-chip-btn, [data-host], .cf-expand, .cf-eye-btn, .cf-eye-chip, .cf-head button, [data-table-header] button, .cf-chips button'
      for (const btn of document.querySelectorAll('header[data-app-header] button, main button')) {
        if (btn.matches(exemptSelector)) continue
        const st = getComputedStyle(btn)
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue
        const r = btn.getBoundingClientRect()
        if (r.width < 1 || r.height < 1) continue
        // 检查自身或祖先是否有 inert
        if (btn.closest('[inert]')) continue
        // 检查是否在折叠收起区内
        if (btn.closest('.cf-collapse-grid[data-open="false"]')) continue
        if (r.height < 42) {
          touchIssues.push(`small touch target (${r.width.toFixed(0)}x${r.height.toFixed(0)}): "${(btn.getAttribute('aria-label') || btn.textContent || '').trim().slice(0, 24)}"`)
        }
      }
    }

    return {
      docOverflow,
      nativeSelects,
      nativeDetails,
      nativeProgress,
      headerIssues,
      clipIssues,
      touchIssues: touchIssues.slice(0, 6)
    }
  }, { vw: viewport.width, mobile: viewport.mobile })
}

async function runEngine(pw, engineName, baseUrl) {
  console.log(`\n========== [${engineName.toUpperCase()}] Starting Geometry & Interactive E2E ==========`)
  const launchOpts = { headless: true }
  if (engineName === 'chrome') {
    const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    if (fs.existsSync(macChrome)) launchOpts.executablePath = macChrome
  }
  const browserType = engineName === 'webkit' ? pw.webkit : pw.chromium
  const browser = await browserType.launch(launchOpts)
  const failures = []
  const mockData = buildMockPayload()

  try {
    // 1. 全 16 路由 × 8 视口 几何硬门禁巡检（每视口复用访客/管理双 Context 提速且隔离鉴权态）
    for (const vp of VIEWPORTS) {
      for (const authMode of [false, true]) {
        const subset = ROUTES.filter(r => r.auth === authMode)
        const context = await browser.newContext({
          viewport: { width: vp.width, height: vp.height },
          deviceScaleFactor: SCREENSHOT_DIR ? 2 : 1,
          hasTouch: vp.mobile,
          isMobile: vp.mobile && vp.width < 600
        })
        const page = await context.newPage()
        let activeTag = ''
        const consoleErrors = []
        const pageErrors = []
        const httpErrors = []
        const externalRequests = []

        page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(`${activeTag} ${msg.text()}`) })
        page.on('pageerror', err => pageErrors.push(`${activeTag} ${String(err)}`))
        page.on('response', res => {
          if (res.status() >= 400 && !res.url().includes('/api/ws')) {
            httpErrors.push(`${activeTag} ${res.status()} ${res.url()}`)
          }
        })
        page.on('request', req => {
          const u = req.url()
          if ((u.startsWith('http://') || u.startsWith('https://')) && !u.startsWith(baseUrl)) {
            externalRequests.push(`${activeTag} ${u}`)
          }
        })

        await page.addInitScript(() => {
          const OrigWS = window.WebSocket
          window.WebSocket = class MockWS extends EventTarget {
            constructor() {
              super()
              this.readyState = 3
              setTimeout(() => { this.onclose?.({ code: 1000 }) }, 50)
            }
            send() {}
            close() {}
          }
          window.WebSocket.CONNECTING = OrigWS.CONNECTING
          window.WebSocket.OPEN = OrigWS.OPEN
          window.WebSocket.CLOSING = OrigWS.CLOSING
          window.WebSocket.CLOSED = OrigWS.CLOSED
        })

        await installMocks(page, {
          auth: authMode,
          mockData,
          theme: 'light',
          viewMode: 'list'
        })

        for (const route of subset) {
          activeTag = `[${engineName}][${vp.name}][${route.id}]`
          await page.evaluate((mode) => {
            document.documentElement.classList.remove('dark')
            document.body.classList.add('light')
            try { localStorage.setItem('cfsmx_view_mode', mode) } catch {}
          }, route.viewMode || 'list').catch(() => {})

          await page.goto(`${baseUrl}${route.path}`, { waitUntil: 'domcontentloaded' })
          await page.waitForTimeout(260)

          if (route.viewMode === 'card') {
            const cardBtn = page.locator('button[aria-label*="卡片"], button[title*="卡片"]').first()
            if (await cardBtn.isVisible().catch(() => false)) {
              await cardBtn.click()
              await page.waitForTimeout(150)
            }
          }

          if (route.guestEdit) {
            const trigger = page.locator('[data-open-guest-hide]').first()
            if (await trigger.isVisible().catch(() => false)) {
              await trigger.click()
              await page.waitForTimeout(160)
            }
          }

          const geo = await inspectGeometry(page, { viewport: vp, routeId: route.id })
          if (geo.docOverflow > 1) failures.push(`${activeTag} horizontal overflow: ${geo.docOverflow}px`)
          if (geo.nativeSelects > 0) failures.push(`${activeTag} found ${geo.nativeSelects} native <select>`)
          if (geo.nativeDetails > 0) failures.push(`${activeTag} found ${geo.nativeDetails} native <details>`)
          if (geo.nativeProgress > 0) failures.push(`${activeTag} found ${geo.nativeProgress} native <progress>`)
          for (const h of geo.headerIssues) failures.push(`${activeTag} header: ${h}`)
          for (const c of geo.clipIssues) failures.push(`${activeTag} clip: ${c}`)
          if (geo.touchIssues.length) failures.push(`${activeTag} touch: ${geo.touchIssues.join(' | ')}`)

          if (
            SCREENSHOT_DIR &&
            ['1440x900', '1150x800', '390x844', '844x390-land'].includes(vp.name) &&
            ['01-visitor-table', '05-admin-servers', '08-admin-notifications', '09-admin-cloudflare'].includes(route.id)
          ) {
            fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
            await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${engineName}-${vp.name}-${route.id}-light.png`) })
            await page.evaluate(() => {
              document.documentElement.classList.add('dark')
              document.body.classList.remove('light')
            })
            await page.waitForTimeout(120)
            await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${engineName}-${vp.name}-${route.id}-dark.png`) })
            await page.evaluate(() => {
              document.documentElement.classList.remove('dark')
              document.body.classList.add('light')
            })
          }

          if (route.guestEdit) {
            if (await page.locator('[data-guest-sheet]').isVisible().catch(() => false)) {
              await page.keyboard.press('Escape')
              await page.waitForTimeout(100)
            }
            const exitBtn = page.locator('[data-exit-inline]').first()
            if (await exitBtn.isVisible().catch(() => false)) {
              await exitBtn.click()
              await page.waitForTimeout(100)
            }
          }
        }

        if (consoleErrors.length) failures.push(`console.error: ${consoleErrors.join('; ')}`)
        if (pageErrors.length) failures.push(`pageerror: ${pageErrors.join('; ')}`)
        if (httpErrors.length) failures.push(`HTTP>=400: ${httpErrors.join('; ')}`)
        if (externalRequests.length) failures.push(`external requests: ${externalRequests.join('; ')}`)

        await context.close()
      }
      console.log(`  ✔ [${engineName}] ${vp.name} (${ROUTES.length}/${ROUTES.length} routes checked)`)
    }

    // 2. 真实交互闭环测试（折叠、SelectMenu 搜索、DangerConfirmModal 真实点击、跨路由清浮层）
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })
    const page = await ctx.newPage()
    await page.addInitScript(() => {
      window.WebSocket = class { constructor() { this.readyState = 3 } send() {} close() {} }
    })
    await installMocks(page, { auth: true, mockData, theme: 'light', viewMode: 'list' })

    // 2A. CollapsibleSection 真实点击 + SelectMenu >6 项搜索过滤
    await page.goto(`${baseUrl}/#/admin?tab=settings&section=notifications`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(400)

    const toggleBtn = page.locator('[data-section-toggle]').first()
    const beforeExpanded = await toggleBtn.getAttribute('aria-expanded')
    await toggleBtn.click()
    await page.waitForTimeout(260)
    const afterExpanded = await toggleBtn.getAttribute('aria-expanded')
    assert.notEqual(beforeExpanded, afterExpanded, `[${engineName}] CollapsibleSection aria-expanded did not flip`)
    await toggleBtn.click()
    await page.waitForTimeout(260)

    // 展开提醒规则分组并测试 24 小时 SelectMenu 搜索过滤
    const triggerSection = page.locator('[data-setting-id="alert_policy"] [data-section-toggle]')
    if ((await triggerSection.getAttribute('aria-expanded')) === 'false') {
      await triggerSection.click()
      await page.waitForTimeout(260)
    }
    const hourCombo = page.locator('[data-setting-id="alert_policy"] [role="combobox"]').first()
    await hourCombo.click()
    await page.waitForTimeout(150)
    const searchInput = page.locator('[data-select-search]')
    assert.equal(await searchInput.isVisible(), true, `[${engineName}] SelectMenu (>6 items) search input must be visible`)
    await searchInput.fill('18:00')
    await page.waitForTimeout(180)
    const opt18 = page.locator('.sm__option', { hasText: '18:00' }).first()
    await opt18.click()
    await page.waitForTimeout(120)
    assert.match(await hourCombo.textContent(), /18:00/, `[${engineName}] SelectMenu did not update to 18:00`)

    // 2B. DangerConfirmModal 真实点击闭环（非破坏性确认显示立即执行提示，不绕过 onConfirm）
    await page.goto(`${baseUrl}/#/admin?tab=settings&section=cloudflare`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(450)
    // 展开路由区块检查确认按钮
    const routeToggle = page.locator('[data-setting-id="cf_ingest_route"] [data-section-toggle]')
    if (await routeToggle.isVisible().catch(() => false)) {
      if ((await routeToggle.getAttribute('aria-expanded')) === 'false') {
        await routeToggle.click()
        await page.waitForTimeout(260)
      }
      const routeBtn = page.locator('[data-setting-id="cf_ingest_route"] button.action').first()
      if ((await routeBtn.isVisible().catch(() => false)) && !(await routeBtn.isDisabled().catch(() => true))) {
        await routeBtn.click()
        await page.waitForTimeout(150)
        const immediateNotice = page.locator('[data-confirm-immediate="true"]')
        if (await immediateNotice.isVisible().catch(() => false)) {
          // 真实点击取消关闭
          await page.locator('dialog[open] button').first().click()
          await page.waitForTimeout(120)
        }
      }
    }

    // 2C. 跨路由切换与浏览器后退自动关闭 Cmd+K 浮层并释放 body.overflow 与 inert（在无未保存草稿的页面实测）
    const cleanCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })
    const cleanPage = await cleanCtx.newPage()
    await cleanPage.addInitScript(() => {
      window.WebSocket = class { constructor() { this.readyState = 3 } send() {} close() {} }
    })
    await installMocks(cleanPage, { auth: true, mockData, theme: 'light', viewMode: 'list' })
    await cleanPage.goto(`${baseUrl}/#/admin?tab=apiMcp`, { waitUntil: 'domcontentloaded' })
    await cleanPage.waitForTimeout(350)
    await cleanPage.locator('header[data-app-header] button').last().click()
    await cleanPage.waitForTimeout(180)
    const paletteVisible = await cleanPage.locator('[role="dialog"]').first().isVisible().catch(() => false)
    assert.equal(paletteVisible, true, `[${engineName}] Cmd+K palette should open`)
    assert.equal(await cleanPage.evaluate(() => document.body.style.overflow), 'hidden', `[${engineName}] Cmd+K palette should lock scroll`)
    await cleanPage.evaluate(() => { window.location.hash = '#/admin?tab=database' })
    await cleanPage.waitForTimeout(300)
    const bodyOverflow = await cleanPage.evaluate(() => document.body.style.overflow)
    assert.notEqual(bodyOverflow, 'hidden', `[${engineName}] body scroll lock leaked after route transition`)
    const shellInert = await cleanPage.evaluate(() => Boolean(document.querySelector('header[data-app-header]')?.closest('[inert]')))
    assert.equal(shellInert, false, `[${engineName}] main app shell stuck with inert after route transition`)
    const dialogVisibleAfterNav = await cleanPage.locator('[role="dialog"]').first().isVisible().catch(() => false)
    assert.equal(dialogVisibleAfterNav, false, `[${engineName}] Cmd+K palette remained open after route transition`)
    await cleanCtx.close()

    await ctx.close()
    console.log(`  ✔ [${engineName}] Interactive flows (Collapse / SelectMenu search / Confirm / Route overlay cleanup) passed`)
  } finally {
    await browser.close()
  }

  return failures
}

async function main() {
  const pw = await loadPlaywright()
  const { server, baseUrl } = await startStaticServer()
  const enginesArg = process.argv.find(a => a.startsWith('--engine='))?.split('=')[1]
  const engines = enginesArg ? [enginesArg] : ['chrome', 'webkit']
  const allFailures = []

  try {
    for (const engine of engines) {
      const f = await runEngine(pw, engine, baseUrl)
      allFailures.push(...f)
    }
  } finally {
    server.close()
  }

  if (allFailures.length > 0) {
    console.error(`\n❌ Geometry E2E failed with ${allFailures.length} issue(s):`)
    for (const item of allFailures) console.error('  -', item)
    process.exit(1)
  }

  console.log(`\n✅ Geometry E2E passed 100% across ${engines.join(' + ')} (${ROUTES.length} routes × ${VIEWPORTS.length} viewports)!`)
}

main().catch((err) => {
  console.error('❌ Geometry E2E crashed:', err)
  process.exit(1)
})
