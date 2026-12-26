// 安装 / 卸载命令的最终字符串生成逻辑集中在这里，供后端（REST/MCP）与前端共用，
// 同时作为纯函数便于 Node 端到端测试。
//
// Tier 3B 严格冻结说明：
// - 上游 Go 探针源仓库与镜像固定为 huilang-me/cfsm-agent / ghcr.io/huilang-me/cfsm-agent:*
// - VPS 专用 Linux 用户与安装模式枚举固定为 cfsm / cfsm-user
// - 服务名固定为 cf-probe，避免破坏已有部署脚本与现网探针管理

import {
  buildInstallInstanceFlag,
  buildUninstallScopeFlag
} from './instanceCommand.js';

export const buildGhRawUrl = (proxy, path) => {
  const base = 'https://raw.githubusercontent.com';
  if (!proxy) return `${base}${path}`;
  const cleanProxy = proxy.replace(/\/$/, '');
  return `${cleanProxy}/${base}${path}`;
};

export const buildAgentInstallerUrl = ({ host = '', targetOs = 'linux', ghProxy = '' } = {}) => {
  const cleanHost = String(host || '').trim().replace(/\/+$/, '');
  const isWindows = targetOs === 'windows';
  if (cleanHost) {
    return `${cleanHost}/${isWindows ? 'install-agent.ps1' : 'install-agent.sh'}`;
  }
  const proxy = String(ghProxy || '').trim();
  // Tier 3B 冻结：上游 Go 探针安装脚本仓库保持 huilang-me/cfsm-agent
  return buildGhRawUrl(
    proxy,
    isWindows ? '/huilang-me/cfsm-agent/main/install.ps1' : '/huilang-me/cfsm-agent/main/install.sh'
  );
};

export const quotePosixShellArg = (value) => `'${String(value).replaceAll("'", `'\"'\"'`)}'`;

export const quotePowerShellArg = (value) => `'${String(value).replaceAll("'", "''")}'`;

export const quotePosixDoubleShellArg = (value) => `"${String(value)
  .replaceAll('\\', '\\\\')
  .replaceAll('"', '\\"')
  .replaceAll('$', '\\$')
  .replaceAll('`', '\\`')}"`;

// Tier 3B 冻结：专用 Linux 用户名保持 cfsm，兼容既有部署与权限隔离约定
export function buildUninstallAsCfsmCommand(command, trans = {}) {
  const runuserCommand = `runuser -u cfsm -- env HOME="\${CFSM_HOME}" XDG_RUNTIME_DIR="/run/user/\${CFSM_UID}" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/\${CFSM_UID}/bus" sh -c ${quotePosixDoubleShellArg(command)}`;
  return [
    '(',
    'set -e',
    `if ! command -v runuser >/dev/null 2>&1; then echo ${quotePosixDoubleShellArg(trans.dedicatedUserUninstallUnsupported)} >&2; exit 1; fi`,
    `id cfsm >/dev/null 2>&1 || { echo ${quotePosixDoubleShellArg(trans.nonRootUninstallUserMissing)} >&2; exit 1; }`,
    'CFSM_UID=$(id -u cfsm)',
    'CFSM_HOME=$(getent passwd cfsm | cut -d: -f6); [ -n "${CFSM_HOME}" ] || CFSM_HOME=/home/cfsm',
    'if [ "$(id -u)" -eq 0 ]; then',
    `  ${runuserCommand}`,
    'elif command -v sudo >/dev/null 2>&1; then',
    `  sudo ${runuserCommand}`,
    'else',
    `  echo ${quotePosixDoubleShellArg(trans.nonRootInstallSudoRequired)} >&2; exit 1`,
    'fi',
    ')'
  ].join('\n');
}

// Tier 3B 冻结：专用 Linux 用户名保持 cfsm，兼容既有部署与权限隔离约定
export function buildInstallAsCfsmCommand(command, runStep, trans = {}) {
  const lines = [
    '(',
    'set -e',
    `if [ ! -d /run/systemd/system ] || ! command -v systemctl >/dev/null 2>&1 || ! command -v loginctl >/dev/null 2>&1 || ! command -v useradd >/dev/null 2>&1 || ! command -v runuser >/dev/null 2>&1; then echo ${quotePosixDoubleShellArg(trans.dedicatedUserSystemdRequired)} >&2; exit 1; fi`,
    'if [ "$(id -u)" -eq 0 ]; then',
    '  as_root() { "$@"; }',
    'elif command -v sudo >/dev/null 2>&1; then',
    '  as_root() { sudo "$@"; }',
    'else',
    `  echo ${quotePosixDoubleShellArg(trans.nonRootInstallSudoRequired)} >&2; exit 1`,
    'fi'
  ];

  lines.push(
    'id cfsm >/dev/null 2>&1 || as_root useradd -m -s /bin/sh cfsm',
    'as_root loginctl enable-linger cfsm'
  );

  lines.push(
    'CFSM_UID=$(id -u cfsm)',
    'as_root systemctl start user@${CFSM_UID}.service',
    'if command -v getent >/dev/null 2>&1; then CFSM_HOME=$(getent passwd cfsm | cut -d: -f6); else CFSM_HOME=/home/cfsm; fi; [ -n "${CFSM_HOME}" ] || CFSM_HOME=/home/cfsm',
    '',
    `# ${runStep}`,
    `as_root runuser -u cfsm -- env HOME="\${CFSM_HOME}" XDG_RUNTIME_DIR="/run/user/\${CFSM_UID}" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/\${CFSM_UID}/bus" sh -c ${quotePosixDoubleShellArg(command)}`,
    ')'
  );
  return lines.join('\n');
}

export function buildUninstallCommand({
  host = '',
  targetOs = 'linux',
  version = 'go',
  ghProxy = '',
  installMode = 'current-user',
  instance = '',
  all = false,
  trans = {}
} = {}) {
  const isGo = version === 'go';
  const proxy = isGo ? String(ghProxy || '').trim() : '';
  if (isGo) {
    const scopeFlag = buildUninstallScopeFlag({ instance, all });
    const scopeParam = scopeFlag ? ` ${scopeFlag}` : '';
    if (targetOs === 'windows') {
      // Tier 3B 冻结：上游 Go 探针仓库保持 huilang-me/cfsm-agent
      const ghUrl = buildGhRawUrl(proxy, '/huilang-me/cfsm-agent/main/install.ps1');
      const proxyParam = proxy ? ` --install-ghproxy=${quotePowerShellArg(proxy)}` : '';
      return `$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ${quotePowerShellArg(ghUrl)} -OutFile $script -UseBasicParsing; PowerShell -ExecutionPolicy Bypass -File $script uninstall${scopeParam}${proxyParam}`;
    }
    const sudoPrefix = targetOs === 'mac' ? 'sudo ' : '';
    // Tier 3B 冻结：上游 Go 探针仓库保持 huilang-me/cfsm-agent
    const ghUrl = buildGhRawUrl(proxy, '/huilang-me/cfsm-agent/main/install.sh');
    const proxyParam = proxy ? ` --install-ghproxy=${quotePosixShellArg(proxy)}` : '';
    const uninstallCommand = `curl -fsSL ${quotePosixShellArg(ghUrl)} | ${sudoPrefix}sh -s -- uninstall${scopeParam}${proxyParam}`;
    if (targetOs === 'linux' && installMode === 'cfsm-user') {
      return buildUninstallAsCfsmCommand(uninstallCommand, trans);
    }
    return uninstallCommand;
  }
  if (targetOs === 'windows') {
    return `$script = Join-Path (Get-Location) 'uninstall-cf-probe.ps1'; Invoke-WebRequest -Uri '${host}/uninstall.ps1' -OutFile $script -UseBasicParsing; PowerShell -ExecutionPolicy Bypass -File $script`;
  }
  return `curl -fsSL '${host}/uninstall.sh' | sh -s`;
}

export function buildCustomInstallCommand({
  host = '',
  targetOs = 'linux',
  installMode = 'current-user',
  ghProxy = '',
  mirror = '',
  channel = '',
  version = '',
  instance = '',
  pingSource = '',
  autoUpdate = false,
  serverId = '',
  secret = '',
  reportUrl = host + '/update',
  ua = '',
  trans = {}
} = {}) {
  const autoUpdateFlag = autoUpdate ? 1 : 0;
  const proxy = String(ghProxy || '').trim();
  const explicitMirror = !proxy ? String(mirror || '').trim() : '';
  const safeChannel = channel === 'beta' ? 'beta' : '';
  const safeVersion = String(version || '').trim();
  const safePingSource = String(pingSource || '').trim();
  const instanceFlag = buildInstallInstanceFlag(instance);
  const isDedicatedUserInstall = targetOs === 'linux' && installMode === 'cfsm-user';
  if (targetOs === 'windows') {
    const params = ['install'];
    if (proxy) params.push(`--install-ghproxy=${quotePowerShellArg(proxy)}`);
    else if (explicitMirror) params.push(`--mirror=${quotePowerShellArg(explicitMirror)}`);
    if (safeChannel) params.push(`--channel=${quotePowerShellArg(safeChannel)}`);
    if (safeVersion) params.push(`--install-version=${quotePowerShellArg(safeVersion)}`);
    if (instanceFlag) params.push(instanceFlag);
    if (safePingSource) params.push(`-ping_source=${quotePowerShellArg(safePingSource)}`);
    params.push(
      `-id='${serverId}'`,
      `-secret=${quotePowerShellArg(secret)}`,
      `-url=${quotePowerShellArg(reportUrl)}`,
      `-auto_update='${autoUpdateFlag}'`
    );
    if (ua) params.push(`-ua=${quotePowerShellArg(ua)}`);
    const installerUrl = buildAgentInstallerUrl({ host, targetOs: 'windows', ghProxy: proxy || explicitMirror });
    return `$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ${quotePowerShellArg(installerUrl)} -OutFile $script -UseBasicParsing; PowerShell -ExecutionPolicy Bypass -File $script ${params.join(' ')}`;
  }
  if (targetOs === 'docker') {
    const safeTag = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(safeVersion)
      ? safeVersion
      : (safeChannel === 'beta' ? 'beta' : 'latest');
    // Tier 3B 冻结：默认镜像保持 ghcr.io/huilang-me/cfsm-agent:*；选择 beta 通道时切至自研 Rust 镜像
    const image = safeChannel === 'beta'
      ? `ghcr.io/tanpengsccd/cfsmx-agent:${safeTag}`
      : `ghcr.io/huilang-me/cfsm-agent:${safeTag}`;
    const uaEnv = ua ? ` -e UA=${quotePosixShellArg(ua)}` : '';
    return [
      'docker run -d --name cf-probe --restart=unless-stopped --network=host --pid=host --cap-drop=ALL --cap-add=NET_RAW \\',
      '  -v cf-probe-data:/data \\',
      '  -v /etc/os-release:/etc/os-release:ro \\',
      `  -e SERVER_ID=${quotePosixShellArg(serverId)} -e SECRET=${quotePosixShellArg(secret)} -e WORKER_URL=${quotePosixShellArg(reportUrl)}${uaEnv} \\`,
      `  ${image}`
    ].join('\n');
  }
  const params = ['install'];
  if (proxy) params.push(`--install-ghproxy=${quotePosixShellArg(proxy)}`);
  else if (explicitMirror) params.push(`--mirror=${quotePosixShellArg(explicitMirror)}`);
  if (safeChannel) params.push(`--channel=${safeChannel}`);
  if (safeVersion) params.push(`--install-version=${quotePosixShellArg(safeVersion)}`);
  if (instanceFlag) params.push(instanceFlag);
  if (safePingSource) params.push(`-ping_source=${quotePosixShellArg(safePingSource)}`);
  params.push(
    `-id=${serverId}`,
    `-secret=${quotePosixShellArg(secret)}`,
    `-url=${/^[A-Za-z0-9.:_/-]+$/.test(reportUrl) ? reportUrl : quotePosixShellArg(reportUrl)}`,
    `-auto_update=${autoUpdateFlag}`
  );
  if (ua) params.push(`-ua=${quotePosixShellArg(ua)}`);
  const installerUrl = buildAgentInstallerUrl({ host, targetOs, ghProxy: proxy || explicitMirror });
  const installCommand = `curl -fsSL ${quotePosixShellArg(installerUrl)} | sh -s -- ${params.join(' ')}`;
  if (!isDedicatedUserInstall) return installCommand;

  return buildInstallAsCfsmCommand(installCommand, trans.nonRootInstallRunStep, trans);
}

// 自动发现模式下安装命令不带 -id：Agent 首次上报时由服务端自动创建服务器。
// name 留空时服务端回退到请求来源 IP；安装用户、代理、版本、名称与自动更新仅影响本次生成的命令。
export function buildAutoDiscoveryInstallCommand({
  host = '',
  targetOs = 'linux',
  installMode = 'current-user',
  ghProxy = '',
  mirror = '',
  channel = '',
  name = '',
  instance = '',
  version = '',
  autoUpdate = false,
  secret = '',
  reportUrl = host + '/update',
  ua = '',
  trans = {}
} = {}) {
  const proxy = String(ghProxy || '').trim();
  const explicitMirror = !proxy ? String(mirror || '').trim() : '';
  const safeChannel = channel === 'beta' ? 'beta' : '';
  const agentVersion = String(version || '').trim();
  const instanceFlag = buildInstallInstanceFlag(instance);
  const autoUpdateFlag = autoUpdate ? 1 : 0;
  const serverName = String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 100);

  if (targetOs === 'windows') {
    const params = ['install'];
    if (proxy) params.push(`--install-ghproxy=${quotePowerShellArg(proxy)}`);
    else if (explicitMirror) params.push(`--mirror=${quotePowerShellArg(explicitMirror)}`);
    if (safeChannel) params.push(`--channel=${quotePowerShellArg(safeChannel)}`);
    if (agentVersion) params.push(`--install-version=${quotePowerShellArg(agentVersion)}`);
    if (instanceFlag) params.push(instanceFlag);
    params.push(
      `-secret=${quotePowerShellArg(secret)}`,
      `-url=${quotePowerShellArg(reportUrl)}`,
      `-auto_update='${autoUpdateFlag}'`
    );
    if (serverName) params.push(`-name=${quotePowerShellArg(serverName)}`);
    if (ua) params.push(`-ua=${quotePowerShellArg(ua)}`);
    const installerUrl = buildAgentInstallerUrl({ host, targetOs: 'windows', ghProxy: proxy || explicitMirror });
    return `$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ${quotePowerShellArg(installerUrl)} -OutFile $script -UseBasicParsing; PowerShell -ExecutionPolicy Bypass -File $script ${params.join(' ')}`;
  }

  const params = ['install'];
  if (proxy) params.push(`--install-ghproxy=${quotePosixShellArg(proxy)}`);
  else if (explicitMirror) params.push(`--mirror=${quotePosixShellArg(explicitMirror)}`);
  if (safeChannel) params.push(`--channel=${safeChannel}`);
  if (agentVersion) params.push(`--install-version=${quotePosixShellArg(agentVersion)}`);
  if (instanceFlag) params.push(instanceFlag);
  params.push(
    `-secret=${quotePosixShellArg(secret)}`,
    `-url=${/^[A-Za-z0-9.:_/-]+$/.test(reportUrl) ? reportUrl : quotePosixShellArg(reportUrl)}`,
    `-auto_update=${autoUpdateFlag}`
  );
  if (serverName) params.push(`-name=${quotePosixShellArg(serverName)}`);
  if (ua) params.push(`-ua=${quotePosixShellArg(ua)}`);
  const installerUrl = buildAgentInstallerUrl({ host, targetOs, ghProxy: proxy || explicitMirror });
  const installCommand = `curl -fsSL ${quotePosixShellArg(installerUrl)} | sh -s -- ${params.join(' ')}`;
  if (targetOs !== 'linux' || installMode !== 'cfsm-user') return installCommand;

  return buildInstallAsCfsmCommand(installCommand, trans.nonRootInstallRunStep, trans);
}
