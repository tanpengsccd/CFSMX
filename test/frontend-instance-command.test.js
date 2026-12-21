import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildInstallInstanceFlag,
  buildUninstallScopeFlag,
  hasInvalidInstanceChars,
  normalizeInstanceName
} from '../src/shared/instanceCommand.js'
import {
  buildAutoDiscoveryInstallCommand,
  buildCustomInstallCommand,
  buildUninstallCommand
} from '../src/shared/installCommand.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const readSource = (relativePath) => readFileSync(resolve(root, relativePath), 'utf8')

const HOST = 'https://api.test'
const SECRET = 'sec123'
const SERVER_ID = 'SID'
const RAW_BASE = 'https://raw.githubusercontent.com/huilang-me/cfsm-agent/main'
const trans = {
  dedicatedUserUninstallUnsupported: 'unsupported',
  nonRootUninstallUserMissing: 'missing',
  nonRootInstallSudoRequired: 'sudo required',
  dedicatedUserSystemdRequired: 'systemd required',
  nonRootInstallRunStep: 'install'
}

test('normalizeInstanceName trims, strips unsafe characters and caps the length', () => {
  assert.equal(normalizeInstanceName('  alpha  '), 'alpha')
  assert.equal(normalizeInstanceName('a b!@#'), 'ab')
  assert.equal(normalizeInstanceName('测试'), '')
  assert.equal(normalizeInstanceName('a\nb'), 'ab')
  assert.equal(normalizeInstanceName(null), '')
  assert.equal(normalizeInstanceName(undefined), '')
  assert.equal(normalizeInstanceName('a'.repeat(40)).length, 32)
})

test('hasInvalidInstanceChars reports unsafe input without flagging surrounding whitespace', () => {
  assert.equal(hasInvalidInstanceChars('alpha'), false)
  assert.equal(hasInvalidInstanceChars('  alpha  '), false)
  assert.equal(hasInvalidInstanceChars('my instance'), true)
  assert.equal(hasInvalidInstanceChars('测试'), true)
  assert.equal(hasInvalidInstanceChars('a'.repeat(33)), true)
})

test('buildInstallInstanceFlag emits a sanitized -instance flag only when needed', () => {
  assert.equal(buildInstallInstanceFlag(''), '')
  assert.equal(buildInstallInstanceFlag('   '), '')
  assert.equal(buildInstallInstanceFlag('alpha'), '-instance=alpha')
  assert.equal(buildInstallInstanceFlag('a b'), '-instance=ab')
  assert.equal(buildInstallInstanceFlag('a;rm -rf /'), '-instance=arm-rf')
})

test('buildUninstallScopeFlag prefers --all over an instance name', () => {
  assert.equal(buildUninstallScopeFlag({}), '')
  assert.equal(buildUninstallScopeFlag({ instance: 'alpha' }), '-instance=alpha')
  assert.equal(buildUninstallScopeFlag({ all: true }), '--all')
  assert.equal(buildUninstallScopeFlag({ instance: 'alpha', all: true }), '--all')
})

// 以下用例直接调用 index.vue 使用的命令构建函数，断言最终命令字符串，
// 覆盖参数顺序、空格与引号，而不是只检查源码里的片段。

test('uninstall command: default instance has no scope flag', () => {
  assert.equal(
    buildUninstallCommand({ host: HOST }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- uninstall`
  )
})

test('uninstall command: instance and --all produce the expected scope flag', () => {
  const base = { host: HOST }
  assert.equal(
    buildUninstallCommand({ ...base, instance: 'alpha' }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- uninstall -instance=alpha`
  )
  assert.equal(
    buildUninstallCommand({ ...base, instance: 'alpha', all: true }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- uninstall --all`
  )
  assert.equal(
    buildUninstallCommand({ ...base, all: true, ghProxy: 'https://ghfast.top/' }),
    `curl -fsSL 'https://ghfast.top/${RAW_BASE}/install.sh' | sh -s -- uninstall --all --install-ghproxy='https://ghfast.top/'`
  )
})

test('uninstall command: mac uses sudo and windows wraps the script download', () => {
  assert.equal(
    buildUninstallCommand({ host: HOST, targetOs: 'mac', instance: 'alpha' }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sudo sh -s -- uninstall -instance=alpha`
  )
  assert.equal(
    buildUninstallCommand({ host: HOST, targetOs: 'windows', all: true }),
    '$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ' +
      `'${RAW_BASE}/install.ps1' -OutFile $script -UseBasicParsing; ` +
      'PowerShell -ExecutionPolicy Bypass -File $script uninstall --all'
  )
})

test('uninstall command: legacy shell version ignores instance flags', () => {
  assert.equal(
    buildUninstallCommand({ host: HOST, version: 'shell', instance: 'alpha', all: true }),
    `curl -fsSL '${HOST}/uninstall.sh' | sh -s`
  )
  assert.equal(
    buildUninstallCommand({ host: HOST, version: 'shell', targetOs: 'windows' }),
    '$script = Join-Path (Get-Location) \'uninstall-cf-probe.ps1\'; ' +
      `Invoke-WebRequest -Uri '${HOST}/uninstall.ps1' -OutFile $script -UseBasicParsing; ` +
      'PowerShell -ExecutionPolicy Bypass -File $script'
  )
})

test('uninstall command: cfsm-user mode wraps the final command for the dedicated user', () => {
  const runuser = `runuser -u cfsm -- env HOME="\${CFSM_HOME}" XDG_RUNTIME_DIR="/run/user/\${CFSM_UID}" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/\${CFSM_UID}/bus" sh -c "curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- uninstall -instance=alpha"`
  const expected = [
    '(',
    'set -e',
    'if ! command -v runuser >/dev/null 2>&1; then echo "unsupported" >&2; exit 1; fi',
    'id cfsm >/dev/null 2>&1 || { echo "missing" >&2; exit 1; }',
    'CFSM_UID=$(id -u cfsm)',
    'CFSM_HOME=$(getent passwd cfsm | cut -d: -f6); [ -n "${CFSM_HOME}" ] || CFSM_HOME=/home/cfsm',
    'if [ "$(id -u)" -eq 0 ]; then',
    `  ${runuser}`,
    'elif command -v sudo >/dev/null 2>&1; then',
    `  sudo ${runuser}`,
    'else',
    '  echo "sudo required" >&2; exit 1',
    'fi',
    ')'
  ].join('\n')
  assert.equal(
    buildUninstallCommand({
      host: HOST,
      instance: 'alpha',
      installMode: 'cfsm-user',
      trans
    }),
    expected
  )
})

test('custom install command: linux uses panel install-agent.sh and keeps the required params in order', () => {
  assert.equal(
    buildCustomInstallCommand({ host: HOST, serverId: SERVER_ID, secret: SECRET }),
    `curl -fsSL '${HOST}/install-agent.sh' | sh -s -- install -id=${SERVER_ID} -secret='${SECRET}' -url=${HOST}/update -auto_update=0`
  )
})

test('custom install command: empty host gracefully falls back to upstream cfsm-agent script', () => {
  assert.equal(
    buildCustomInstallCommand({
      host: '',
      serverId: SERVER_ID,
      secret: SECRET,
      ghProxy: 'https://ghfast.top/'
    }),
    `curl -fsSL 'https://ghfast.top/${RAW_BASE}/install.sh' | sh -s -- install ` +
      `--install-ghproxy='https://ghfast.top/' -id=${SERVER_ID} -secret='${SECRET}' -url=/update -auto_update=0`
  )
  assert.equal(
    buildCustomInstallCommand({
      host: '',
      serverId: SERVER_ID,
      secret: SECRET,
      targetOs: 'windows'
    }),
    '$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ' +
      `'${RAW_BASE}/install.ps1' -OutFile $script -UseBasicParsing; ` +
      `PowerShell -ExecutionPolicy Bypass -File $script install -id='${SERVER_ID}' ` +
      `-secret='${SECRET}' -url='/update' -auto_update='0'`
  )
})

test('custom install command: instance, proxy, version, UA and auto update are all emitted with panel wrapper', () => {
  assert.equal(
    buildCustomInstallCommand({
      host: HOST,
      serverId: SERVER_ID,
      secret: SECRET,
      targetOs: 'linux',
      instance: 'alpha',
      ghProxy: 'https://ghfast.top/',
      version: '1.1.4',
      autoUpdate: true,
      ua: 'myUA'
    }),
    `curl -fsSL '${HOST}/install-agent.sh' | sh -s -- install ` +
      `--install-ghproxy='https://ghfast.top/' --install-version='1.1.4' -instance=alpha ` +
      `-id=${SERVER_ID} -secret='${SECRET}' -url=${HOST}/update -auto_update=1 -ua='myUA'`
  )
})

test('custom install command: cfsm-user dedicated mode uses panel install-agent.sh inside runuser', () => {
  const cmd = buildCustomInstallCommand({
    host: HOST,
    serverId: SERVER_ID,
    secret: SECRET,
    targetOs: 'linux',
    installMode: 'cfsm-user',
    trans
  })
  assert.ok(cmd.includes(`curl -fsSL '${HOST}/install-agent.sh' | sh -s -- install`))
  assert.ok(cmd.includes('runuser -u cfsm'))
})

test('custom install command: windows uses panel install-agent.ps1, instance flag and PowerShell quoting', () => {
  assert.equal(
    buildCustomInstallCommand({
      host: HOST,
      serverId: SERVER_ID,
      secret: SECRET,
      targetOs: 'windows',
      instance: 'beta'
    }),
    '$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ' +
      `'${HOST}/install-agent.ps1' -OutFile $script -UseBasicParsing; ` +
      `PowerShell -ExecutionPolicy Bypass -File $script install -instance=beta -id='${SERVER_ID}' ` +
      `-secret='${SECRET}' -url='${HOST}/update' -auto_update='0'`
  )
})

test('custom install command: ping_source is emitted and trimmed when specified', () => {
  assert.equal(
    buildCustomInstallCommand({
      host: HOST,
      serverId: SERVER_ID,
      secret: SECRET,
      pingSource: '  192.0.2.10  '
    }),
    `curl -fsSL '${HOST}/install-agent.sh' | sh -s -- install -ping_source='192.0.2.10' ` +
      `-id=${SERVER_ID} -secret='${SECRET}' -url=${HOST}/update -auto_update=0`
  )
})

test('custom install command: windows quotes IPv6 ping_source for PowerShell', () => {
  assert.equal(
    buildCustomInstallCommand({
      host: HOST,
      serverId: SERVER_ID,
      secret: SECRET,
      targetOs: 'windows',
      pingSource: '2001:db8::1'
    }),
    '$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ' +
      `'${HOST}/install-agent.ps1' -OutFile $script -UseBasicParsing; ` +
      `PowerShell -ExecutionPolicy Bypass -File $script install -ping_source='2001:db8::1' ` +
      `-id='${SERVER_ID}' -secret='${SECRET}' -url='${HOST}/update' -auto_update='0'`
  )
})

test('custom install command: blank ping_source is omitted and docker ignores it', () => {
  const base = { host: HOST, serverId: SERVER_ID, secret: SECRET }
  assert.ok(!buildCustomInstallCommand({ ...base, pingSource: '   ' }).includes('ping_source'))
  assert.ok(!buildCustomInstallCommand({ ...base, targetOs: 'docker', pingSource: '192.0.2.10' }).includes('PING_SOURCE'))
})

test('custom install command: docker ignores the instance name', () => {
  const expected = [
    'docker run -d --name cf-probe --restart=unless-stopped --network=host --pid=host --cap-drop=ALL --cap-add=NET_RAW \\',
    '  -v cf-probe-data:/data \\',
    '  -v /etc/os-release:/etc/os-release:ro \\',
    `  -e SERVER_ID='${SERVER_ID}' -e SECRET='${SECRET}' -e WORKER_URL='${HOST}/update' -e UA='myUA' \\`,
    '  ghcr.io/huilang-me/cfsm-agent:1.1.4'
  ].join('\n')
  assert.equal(
    buildCustomInstallCommand({
      host: HOST,
      serverId: SERVER_ID,
      secret: SECRET,
      targetOs: 'docker',
      instance: 'alpha',
      version: '1.1.4',
      ua: 'myUA'
    }),
    expected
  )
})

test('auto discovery command: linux installs via panel install-agent.sh by secret only, with instance and name', () => {
  assert.equal(
    buildAutoDiscoveryInstallCommand({
      host: HOST,
      secret: SECRET,
      instance: 'beta',
      name: 'My Server',
      autoUpdate: true
    }),
    `curl -fsSL '${HOST}/install-agent.sh' | sh -s -- install -instance=beta ` +
      `-secret='${SECRET}' -url=${HOST}/update -auto_update=1 -name='My Server'`
  )
})

test('auto discovery command: windows uses panel install-agent.ps1 and includes the instance flag', () => {
  assert.equal(
    buildAutoDiscoveryInstallCommand({
      host: HOST,
      secret: SECRET,
      targetOs: 'windows',
      instance: 'beta'
    }),
    '$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ' +
      `'${HOST}/install-agent.ps1' -OutFile $script -UseBasicParsing; ` +
      `PowerShell -ExecutionPolicy Bypass -File $script install -instance=beta -secret='${SECRET}' ` +
      `-url='${HOST}/update' -auto_update='0'`
  )
})

test('auto discovery command: empty host falls back to upstream script and cfsm-user uses panel wrapper', () => {
  assert.equal(
    buildAutoDiscoveryInstallCommand({
      host: '',
      secret: SECRET,
      ghProxy: 'https://ghfast.top/'
    }),
    `curl -fsSL 'https://ghfast.top/${RAW_BASE}/install.sh' | sh -s -- install ` +
      `--install-ghproxy='https://ghfast.top/' -secret='${SECRET}' -url=/update -auto_update=0`
  )
  const cfsmCmd = buildAutoDiscoveryInstallCommand({
    host: HOST,
    secret: SECRET,
    installMode: 'cfsm-user',
    trans
  })
  assert.ok(cfsmCmd.includes(`curl -fsSL '${HOST}/install-agent.sh' | sh -s -- install`))
})

const modals = ['CopyCommandModal', 'AutoDiscoveryModal', 'DeleteServerModal'].map(name =>
  readSource('src/frontend/components/admin/' + name + '.vue'))

test('三个命令弹窗复用共享构造器和实例名校验', () => {
  for (const source of modals) {
    assert.match(source, /shared\/installCommand.js/)
    assert.match(source, /hasInvalidInstanceChars\(instance.value\)/)
    assert.match(source, /v-model.trim="instance"/)
    assert.match(source, /role="alert"[^>]*>.*t\('instanceError'\)/)
    assert.doesNotMatch(source, /const (normalizeInstanceName|buildGhRawUrl|quotePosixShellArg)\s*=/)
  }
  assert.match(modals[0], /buildCustomInstallCommand\(\{/)
  assert.match(modals[1], /buildAutoDiscoveryInstallCommand\(\{/)
  assert.match(modals[2], /buildUninstallCommand\(\{/)
})

test('安装使用独立上报地址与多面板提示，Docker 隐藏实例，卸载全部时不显示实例警告', () => {
  for (const source of modals.slice(0, 2)) {
    assert.match(source, /reportUrl: buildReportUrl\(getApiBaseByIndex\(props.apiIndex\), props.settings\)/)
    assert.match(source, /t\('multiPanelInstallHint'\)/)
  }
  assert.match(modals[0], /t\('pingSource'\)[\s\S]*v-model.trim="pingSource"/)
  assert.match(modals[0], /pingSource: targetOs.value === 'docker' \? '' : pingSource.value/)
  assert.match(modals[0], /v-if="targetOs !== 'docker'"[\s\S]*v-model.trim="instance"/)
  assert.match(modals[2], /v-if="instanceHasInvalidChars && !deleteAllInstances"/)
})

import { setupSteps, reportingPlan, nextSwitch } from '../src/frontend/utils/onboarding.js'

test('setup progress derives from saved settings and first report independently of the clipboard', () => {
  assert.deepEqual(setupSteps({}, [], false), [false,false,false,false,false])
  assert.deepEqual(setupSteps({ password_configured: true }, [{}], true), [true,true,true,false,false])
  assert.deepEqual(setupSteps({ password_configured: true, tg_bot_token: true, cloudflare_account_id: true, cloudflare_token: true },
    [{ last_updated: Date.now() }], false), [true,true,true,true,true])
})

test('WSS preference survives HTTP periods and estimates honor UTC and agent compatibility', () => {
  const now = new Date('2026-05-03T23:33:00Z')
  const settings = { wss_report_enabled: true, wss_report_hours: [23] }
  assert.equal(nextSwitch([23], now).getUTCHours(), 0)
  assert.equal(nextSwitch([], now), null)
  assert.equal(reportingPlan(settings, 'auto', 60, 2, '1.0.10', now).messages, 1800)
  assert.equal(reportingPlan(settings, 'auto', 60, 2, '1.0.9', now).http, 1440)
  assert.equal(reportingPlan(settings, 'http', 30, 2, '', now).http, 2880)
})
