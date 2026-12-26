# CFSMX 通用多面板（N 面板）智能安装与容灾引导脚本（Windows PowerShell 5.1+ / 7+）
# 默认安装自研 Rust 跨平台探针 tanpengsccd/cfsmx-agent：
#   - 方案 A 三重容灾：显式 -Mirror/--mirror/-InstallGhProxy -> GitHub 直连重试 -> 内置公共加速源自动回退
#   - 内容完整性双重硬校验：PE 魔数 MZ (0x4D 0x5A) + Get-FileHash SHA256 对照 checksums.txt 逐字节校验
#   - 自动注册 Windows SCM 原生服务并无损迁移同面板旧 cf-probe，支持 --legacy-go 回退旧 Go 探针
# 源码明文可审计，零外部依赖。

$ErrorActionPreference = 'Stop'

# 兼容 Windows 8 / Server 2012 R2 等默认禁用 TLS 1.2 的环境
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$CfsmxAgentRepo = if (-not [string]::IsNullOrWhiteSpace($env:CFSMX_AGENT_REPO)) { $env:CFSMX_AGENT_REPO } else { 'tanpengsccd/cfsmx-agent' }
$CfsmxGithubBase = if (-not [string]::IsNullOrWhiteSpace($env:CFSMX_GITHUB_BASE)) { $env:CFSMX_GITHUB_BASE } else { 'https://github.com' }
$CfsmxGithubApiBase = if (-not [string]::IsNullOrWhiteSpace($env:CFSMX_GITHUB_API_BASE)) { $env:CFSMX_GITHUB_API_BASE } else { 'https://api.github.com' }
$CfsmxFallbackMirrors = if (-not [string]::IsNullOrWhiteSpace($env:CFSMX_FALLBACK_MIRRORS)) {
  @($env:CFSMX_FALLBACK_MIRRORS -split '\s+' | Where-Object { $_ })
} else {
  @('https://gh-proxy.org', 'https://hk.gh-proxy.org')
}
$CfsmxRetryMax = if ($env:CFSMX_RETRY_MAX -match '^\d+$') { [int]$env:CFSMX_RETRY_MAX } else { 3 }
$CfsmxRetrySleepSec = if ($env:CFSMX_RETRY_SLEEP_SEC -match '^\d+$') { [int]$env:CFSMX_RETRY_SLEEP_SEC } else { 2 }

$UpstreamRawBase = 'https://raw.githubusercontent.com/huilang-me/cfsm-agent/main'
$InstanceNameRegex = '^[a-z0-9][a-z0-9_-]{0,31}$'

function Remove-TrailingSlashes {
  param([string]$Value)
  if ($null -eq $Value) { return '' }
  return $Value.TrimEnd('/')
}

function Trim-AndUnquote {
  param([string]$Value)
  if ($null -eq $Value) { return '' }
  $v = $Value.Trim()
  if (($v.StartsWith('"') -and $v.EndsWith('"') -and $v.Length -ge 2) -or
      ($v.StartsWith("'") -and $v.EndsWith("'") -and $v.Length -ge 2)) {
    $v = $v.Substring(1, $v.Length - 2)
  }
  return $v.Trim()
}

function Normalize-PanelUrl {
  param([string]$Value)
  $raw = Remove-TrailingSlashes (Trim-AndUnquote $Value)
  if ([string]::IsNullOrWhiteSpace($raw)) { return '' }
  if ($raw -match '^([A-Za-z][A-Za-z0-9+.-]*)://([^/]+)(.*)$') {
    $scheme = $Matches[1].ToLowerInvariant()
    $auth = $Matches[2].ToLowerInvariant()
    $path = $Matches[3]
    return "${scheme}://${auth}${path}"
  }
  return $raw
}

function Test-ValidInstanceName {
  param([string]$Name)
  if ([string]::IsNullOrEmpty($Name)) { return $false }
  return $Name -cmatch $InstanceNameRegex
}

function ConvertTo-SafeSlug {
  param([string]$Raw)
  if ([string]::IsNullOrWhiteSpace($Raw)) { return 'panel' }
  $slug = $Raw.ToLowerInvariant() -replace '[^a-z0-9_-]', '-'
  $slug = $slug -replace '-{2,}', '-'
  $slug = $slug.Trim('-', '_')
  if ([string]::IsNullOrEmpty($slug)) { return 'panel' }
  if ($slug -notmatch '^[a-z0-9]') {
    $slug = "p-$slug"
  }
  if ($slug.Length -gt 28) {
    $slug = $slug.Substring(0, 28).TrimEnd('-', '_')
  }
  if ([string]::IsNullOrEmpty($slug)) { return 'panel' }
  return $slug
}

function Test-GenericSubdomain {
  param([string]$Seg)
  return $Seg -in @('www', 'panel', 'monitor', 'status', 'cfsm', 'cfsmx', 'app', 'api', 'probe', 'tz', 'vps', 'server', 'node', 'dash', 'dashboard')
}

function Test-CommonTldSegment {
  param([string]$Seg)
  return $Seg -in @('com', 'net', 'org', 'io', 'dev', 'cn', 'co', 'me', 'xyz', 'top', 'cc', 'work', 'site', 'app', 'cloud', 'info', 'biz', 'tv', 'uk', 'jp', 'de', 'fr', 'us', 'workers', 'pages')
}

function Get-BaseSlugFromUrl {
  param([string]$Url)
  $norm = Normalize-PanelUrl $Url
  if ([string]::IsNullOrEmpty($norm)) { return 'panel' }

  $hostPart = $norm -replace '^[a-z][a-z0-9+.-]*://', ''
  $hostPart = ($hostPart -split '/')[0]
  if ($hostPart.Contains('@')) {
    $hostPart = ($hostPart -split '@')[-1]
  }

  if ($hostPart.StartsWith('[')) {
    $endIdx = $hostPart.IndexOf(']')
    if ($endIdx -gt 1) {
      $hostPart = $hostPart.Substring(1, $endIdx - 1)
    }
  } elseif ($hostPart.Contains(':')) {
    $hostPart = ($hostPart -split ':')[0]
  }

  if ([string]::IsNullOrWhiteSpace($hostPart)) { return 'panel' }

  # IPv4 / IPv6
  if ($hostPart -match '^[0-9.]+$' -or $hostPart.Contains(':')) {
    return ConvertTo-SafeSlug "ip-$hostPart"
  }

  $parts = $hostPart -split '\.'
  $pick = $parts[0]
  if ((Test-GenericSubdomain $pick) -and $parts.Length -ge 2) {
    $second = $parts[1]
    if (-not [string]::IsNullOrEmpty($second) -and -not (Test-CommonTldSegment $second)) {
      if ((Test-GenericSubdomain $second) -and $parts.Length -ge 3 -and -not (Test-CommonTldSegment $parts[2])) {
        $pick = $parts[2]
      } else {
        $pick = $second
      }
    }
  }
  return ConvertTo-SafeSlug $pick
}

function Read-WorkerUrlFromConf {
  param([string]$ConfPath)
  if (-not (Test-Path -LiteralPath $ConfPath -PathType Leaf)) { return '' }
  foreach ($line in Get-Content -LiteralPath $ConfPath -ErrorAction SilentlyContinue) {
    $trimmed = $line.Trim()
    if ([string]::IsNullOrEmpty($trimmed) -or $trimmed.StartsWith('#')) { continue }
    if ($trimmed -match '(?:^|\s)WORKER_URL=(.*)$') {
      return Trim-AndUnquote $Matches[1]
    }
  }
  return ''
}

function Get-ConfigBaseDir {
  if (-not [string]::IsNullOrWhiteSpace($env:CFSMX_CONFIG_BASE_DIR)) {
    return $env:CFSMX_CONFIG_BASE_DIR
  }
  if (-not [string]::IsNullOrWhiteSpace($env:ProgramData)) {
    return $env:ProgramData
  }
  return 'C:\ProgramData'
}

function Add-InstanceIfMissing {
  param(
    [System.Collections.Generic.List[object]]$Items,
    [string]$Name,
    [string]$Label,
    [string]$RawUrl
  )
  foreach ($existing in $Items) {
    if ($existing.Name -ceq $Name) { return }
  }
  $Items.Add([PSCustomObject]@{
    Name    = $Name
    Label   = $Label
    RawUrl  = $RawUrl
    NormUrl = Normalize-PanelUrl $RawUrl
  })
}

function Get-ExistingInstances {
  $baseDir = Get-ConfigBaseDir
  $items = New-Object System.Collections.Generic.List[object]

  foreach ($prefix in @('cf-probe', 'cfsmx-agent')) {
    $defaultConf = Join-Path (Join-Path $baseDir $prefix) 'config.conf'
    if (Test-Path -LiteralPath $defaultConf -PathType Leaf) {
      $rawUrl = Read-WorkerUrlFromConf $defaultConf
      Add-InstanceIfMissing -Items $items -Name '' -Label "${prefix}（默认）" -RawUrl $rawUrl
    }

    if (Test-Path -LiteralPath $baseDir -PathType Container) {
      $dirs = Get-ChildItem -LiteralPath $baseDir -Directory -Filter "${prefix}-*" -ErrorAction SilentlyContinue | Sort-Object Name
      foreach ($dir in $dirs) {
        $confPath = Join-Path $dir.FullName 'config.conf'
        if (-not (Test-Path -LiteralPath $confPath -PathType Leaf)) { continue }

        $suffix = $dir.Name.Substring(("${prefix}-").Length)
        if ($prefix -eq 'cf-probe') {
          $instFile = Join-Path $dir.FullName '.instance'
          if (-not (Test-Path -LiteralPath $instFile -PathType Leaf)) { continue }
          $instVal = ((Get-Content -LiteralPath $instFile -TotalCount 1 -ErrorAction SilentlyContinue) -join '').Trim()
          if ([string]::IsNullOrEmpty($instVal) -or $instVal -cne $suffix) { continue }
        } else {
          $instVal = $suffix
        }
        if (-not (Test-ValidInstanceName $instVal)) { continue }

        $rawUrl = Read-WorkerUrlFromConf $confPath
        Add-InstanceIfMissing -Items $items -Name $instVal -Label "${prefix}-${instVal}" -RawUrl $rawUrl
      }
    }
  }

  return $items
}

function Test-InstanceExists {
  param(
    [System.Collections.Generic.List[object]]$Instances,
    [string]$Candidate
  )
  foreach ($item in $Instances) {
    if ($item.Name -ceq $Candidate) { return $true }
  }
  return $false
}

function Get-SuggestedUniqueInstanceName {
  param(
    [System.Collections.Generic.List[object]]$Instances,
    [string]$TargetUrl
  )
  $base = Get-BaseSlugFromUrl $TargetUrl
  if (-not (Test-InstanceExists -Instances $Instances -Candidate $base)) {
    return $base
  }
  $idx = 2
  while ($true) {
    $suffix = "-$idx"
    $maxBase = 32 - $suffix.Length
    $trimmed = if ($base.Length -gt $maxBase) { $base.Substring(0, $maxBase).TrimEnd('-', '_') } else { $base }
    if ([string]::IsNullOrEmpty($trimmed)) { $trimmed = 'p' }
    $cand = "$trimmed$suffix"
    if (-not (Test-InstanceExists -Instances $Instances -Candidate $cand)) {
      return $cand
    }
    $idx++
  }
}

function Write-InstanceList {
  param([System.Collections.Generic.List[object]]$Instances)
  $n = 1
  foreach ($item in $Instances) {
    $urlDisp = if ([string]::IsNullOrWhiteSpace($item.RawUrl)) { '(未知面板 URL)' } else { $item.RawUrl }
    Write-Host ("  {0}. {1,-24} -> {2}" -f $n, $item.Label, $urlDisp)
    $n++
  }
}

function Get-UpstreamUrl {
  param([string]$Proxy, [string]$FileName)
  if (-not [string]::IsNullOrWhiteSpace($Proxy)) {
    $cleanProxy = Remove-TrailingSlashes $Proxy
    return "${cleanProxy}/${UpstreamRawBase}/${FileName}"
  }
  return "${UpstreamRawBase}/${FileName}"
}

function Quote-PsSingle {
  param([string]$Value)
  return "'" + ($Value -replace "'", "''") + "'"
}

# ---------------------------------------------------------------------------
# 方案 A：自研 Rust 探针 cfsmx-agent 多源容灾下载、PE 魔数 + SHA-256 双重校验与原子落盘
# ---------------------------------------------------------------------------

function Get-WindowsAssetName {
  $arch = ''
  try {
    $arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
  } catch {
    $arch = [string]$env:PROCESSOR_ARCHITECTURE
  }
  if ($arch -match 'arm64|aarch64') {
    return 'cfsmx-agent-windows-arm64.exe'
  }
  return 'cfsmx-agent-windows-amd64.exe'
}

function Get-CandidateUrls {
  param(
    [string]$GitHubUrl,
    [string]$ExplicitMirror
  )
  $list = New-Object System.Collections.Generic.List[object]
  $cleanExplicit = Remove-TrailingSlashes $ExplicitMirror
  if (-not [string]::IsNullOrWhiteSpace($cleanExplicit)) {
    $list.Add([PSCustomObject]@{ IsDirect = $false; Attempts = 2; Label = "显式镜像 $cleanExplicit"; Url = "${cleanExplicit}/${GitHubUrl}" })
  }
  $list.Add([PSCustomObject]@{ IsDirect = $true; Attempts = $CfsmxRetryMax; Label = 'GitHub 直连'; Url = $GitHubUrl })
  foreach ($fb in $CfsmxFallbackMirrors) {
    $cleanFb = Remove-TrailingSlashes $fb
    if ([string]::IsNullOrWhiteSpace($cleanFb) -or $cleanFb -eq $cleanExplicit) { continue }
    $list.Add([PSCustomObject]@{ IsDirect = $false; Attempts = 1; Label = "公共加速源 $cleanFb"; Url = "${cleanFb}/${GitHubUrl}" })
  }
  return $list
}

function Invoke-DownloadWithRetry {
  param(
    [string]$Url,
    [string]$OutFile,
    [int]$MaxAttempts = 1
  )
  for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
    if (Test-Path -LiteralPath $OutFile -PathType Leaf) {
      Remove-Item -LiteralPath $OutFile -Force -ErrorAction SilentlyContinue
    }
    try {
      Invoke-WebRequest -Uri $Url -OutFile $OutFile -UseBasicParsing -TimeoutSec 45 -UserAgent 'cfsmx-installer/2.0'
      if ((Test-Path -LiteralPath $OutFile -PathType Leaf) -and (Get-Item -LiteralPath $OutFile).Length -gt 0) {
        return @{ Ok = $true; StatusCode = 200 }
      }
    } catch {
      $code = 0
      try {
        if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
          $code = [int]$_.Exception.Response.StatusCode
        }
      } catch {}
      if ($code -eq 404) {
        return @{ Ok = $false; StatusCode = 404; Error = $_.Exception.Message }
      }
      if ($attempt -lt $MaxAttempts) {
        Write-Host "[WARN] 拉取 $Url 失败（HTTP $code），${CfsmxRetrySleepSec} 秒后重试（第 $($attempt + 1)/${MaxAttempts} 次）..."
        if ($CfsmxRetrySleepSec -gt 0) { Start-Sleep -Seconds $CfsmxRetrySleepSec }
      } else {
        return @{ Ok = $false; StatusCode = $code; Error = $_.Exception.Message }
      }
    }
  }
  return @{ Ok = $false; StatusCode = 0 }
}

function Test-LooksLikeHtml {
  param([string]$Text)
  if ([string]::IsNullOrWhiteSpace($Text)) { return $true }
  $sample = $Text.Substring(0, [Math]::Min($Text.Length, 256)).ToLowerInvariant()
  return $sample.Contains('<!doctype') -or $sample.Contains('<html') -or $sample.Contains('<head') -or $sample.Contains('<body')
}

function Find-Sha256InChecksums {
  param(
    [string]$Content,
    [string]$AssetName
  )
  if (Test-LooksLikeHtml $Content) { return '' }
  foreach ($line in ($Content -split "`r?`n")) {
    $trimmed = $line.Trim()
    if ([string]::IsNullOrEmpty($trimmed) -or $trimmed.StartsWith('#')) { continue }
    $parts = $trimmed -split '\s+'
    if ($parts.Length -ge 2) {
      $hash = $parts[0].ToLowerInvariant()
      $name = $parts[1].TrimStart('*')
      if ($name -ceq $AssetName -and $hash -match '^[0-9a-f]{64}$') {
        return $hash
      }
    }
  }
  return ''
}

function Test-PeBinaryMagic {
  param([string]$FilePath)
  if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) { return $false }
  $item = Get-Item -LiteralPath $FilePath
  if ($item.Length -lt 4) { return $false }
  $stream = [System.IO.File]::OpenRead($FilePath)
  try {
    $buf = New-Object byte[] 4
    $read = $stream.Read($buf, 0, 4)
    if ($read -lt 2) { return $false }
    # Windows PE 可执行文件魔数必须为 MZ (0x4D 0x5A)
    return ($buf[0] -eq 0x4D -and $buf[1] -eq 0x5A)
  } finally {
    $stream.Dispose()
  }
}

function Resolve-CfsmxReleaseTag {
  param(
    [string]$ExplicitVersion,
    [string]$Channel,
    [bool]$ChannelExplicit,
    [string]$ExplicitMirror,
    [string]$TmpDir
  )
  if (-not [string]::IsNullOrWhiteSpace($ExplicitVersion) -and $ExplicitVersion -ne 'latest') {
    if ($ExplicitVersion.StartsWith('v')) { return @{ Tag = $ExplicitVersion; Channel = $Channel } }
    return @{ Tag = "v$ExplicitVersion"; Channel = $Channel }
  }

  $effChannel = if ([string]::IsNullOrWhiteSpace($Channel)) { 'stable' } else { $Channel }
  $apiBase = Remove-TrailingSlashes $CfsmxGithubApiBase
  $tmpJson = Join-Path $TmpDir 'release.json'

  if ($effChannel -eq 'beta') {
    $apiUrl = "${apiBase}/repos/${CfsmxAgentRepo}/releases?per_page=20"
    foreach ($cand in (Get-CandidateUrls -GitHubUrl $apiUrl -ExplicitMirror $ExplicitMirror)) {
      $res = Invoke-DownloadWithRetry -Url $cand.Url -OutFile $tmpJson -MaxAttempts $cand.Attempts
      if ($res.Ok) {
        try {
          $rels = Get-Content -LiteralPath $tmpJson -Raw | ConvertFrom-Json
          foreach ($rel in @($rels)) {
            if (-not $rel.draft -and -not [string]::IsNullOrWhiteSpace($rel.tag_name)) {
              return @{ Tag = [string]$rel.tag_name; Channel = 'beta' }
            }
          }
        } catch {}
      }
    }
    throw "无法解析 ${CfsmxAgentRepo} Beta 预发布版本，请检查网络或显式指定 --version=v0.1.0-beta.1"
  }

  $latestUrl = "${apiBase}/repos/${CfsmxAgentRepo}/releases/latest"
  $saw404 = $false
  foreach ($cand in (Get-CandidateUrls -GitHubUrl $latestUrl -ExplicitMirror $ExplicitMirror)) {
    $res = Invoke-DownloadWithRetry -Url $cand.Url -OutFile $tmpJson -MaxAttempts $cand.Attempts
    if ($res.Ok) {
      try {
        $rel = Get-Content -LiteralPath $tmpJson -Raw | ConvertFrom-Json
        if (-not $rel.draft -and -not $rel.prerelease -and -not [string]::IsNullOrWhiteSpace($rel.tag_name)) {
          return @{ Tag = [string]$rel.tag_name; Channel = 'stable' }
        }
      } catch {}
    } elseif ($res.StatusCode -eq 404) {
      if ($cand.IsDirect) {
        $saw404 = $true
        break
      }
      Write-Host "[WARN] $($cand.Label) 对 /releases/latest 返回 HTTP 404（镜像可能不支持代理 GitHub API），继续尝试下一来源..."
    }
  }

  if ($saw404) {
    if ($ChannelExplicit) {
      throw "仓库 ${CfsmxAgentRepo} 尚未发布正式稳定版（/releases/latest 返回 404）。请传入 -Channel beta 或 --version=v0.1.0-beta.1 安装最新预发布版。"
    }
    Write-Host "[WARN] 仓库 ${CfsmxAgentRepo} 尚未发布正式稳定版，正在自动回退至最新 Beta 预发布版（可显式传入 -Channel beta 或 --version=...）"
    return Resolve-CfsmxReleaseTag -ExplicitVersion '' -Channel 'beta' -ChannelExplicit $true -ExplicitMirror $ExplicitMirror -TmpDir $TmpDir
  }

  throw "无法获取 ${CfsmxAgentRepo} 最新版本信息，请检查网络或使用 -Mirror <加速源> / --version=<版本号>"
}

function Install-CfsmxAgentBinary {
  param(
    [string]$ExplicitVersion,
    [string]$Channel,
    [bool]$ChannelExplicit,
    [string]$ExplicitMirror
  )
  $assetName = Get-WindowsAssetName
  $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("cfsmx-install-{0}" -f ([Guid]::NewGuid().ToString('N')))
  New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

  try {
    $resolved = Resolve-CfsmxReleaseTag -ExplicitVersion $ExplicitVersion -Channel $Channel -ChannelExplicit $ChannelExplicit -ExplicitMirror $ExplicitMirror -TmpDir $tmpDir
    $tag = $resolved.Tag
    $finalChannel = $resolved.Channel
    Write-Host "[INFO] 目标文件: $assetName（版本 $tag）"

    $ghBase = Remove-TrailingSlashes $CfsmxGithubBase
    $checksumsUrl = "${ghBase}/${CfsmxAgentRepo}/releases/download/${tag}/checksums.txt"
    $assetUrl = "${ghBase}/${CfsmxAgentRepo}/releases/download/${tag}/${assetName}"

    # 第 1 步：多源获取并校验 checksums.txt
    $expectedSha = ''
    $csFile = Join-Path $tmpDir 'checksums.txt'
    foreach ($cand in (Get-CandidateUrls -GitHubUrl $checksumsUrl -ExplicitMirror $ExplicitMirror)) {
      Write-Host "[INFO] 正在获取校验清单 checksums.txt（$($cand.Label)）..."
      $res = Invoke-DownloadWithRetry -Url $cand.Url -OutFile $csFile -MaxAttempts $cand.Attempts
      if ($res.Ok) {
        $text = Get-Content -LiteralPath $csFile -Raw -ErrorAction SilentlyContinue
        $sha = Find-Sha256InChecksums -Content $text -AssetName $assetName
        if (-not [string]::IsNullOrEmpty($sha)) {
          $expectedSha = $sha
          break
        }
        Write-Host "[WARN] $($cand.Label) 返回的 checksums.txt 无效或不含 $assetName（可能为 HTML 错页），切换下一来源..."
      } else {
        Write-Host "[WARN] $($cand.Label) 获取 checksums.txt 失败（HTTP $($res.StatusCode)），切换下一来源..."
      }
    }
    if ([string]::IsNullOrEmpty($expectedSha)) {
      throw '所有来源均无法获取有效的 checksums.txt（请检查网络或指定 -Mirror <加速源>）'
    }
    Write-Host "[INFO] 已锁定 $assetName 期望 SHA-256: $expectedSha"

    # 第 2 步：多源下载 + PE 魔数 MZ + SHA-256 双重硬校验
    $binStage = Join-Path $tmpDir "${assetName}.staging"
    $verified = $false
    foreach ($cand in (Get-CandidateUrls -GitHubUrl $assetUrl -ExplicitMirror $ExplicitMirror)) {
      Write-Host "[INFO] 正在下载 $assetName（$($cand.Label)）..."
      $res = Invoke-DownloadWithRetry -Url $cand.Url -OutFile $binStage -MaxAttempts $cand.Attempts
      if (-not $res.Ok) {
        Write-Host "[WARN] $($cand.Label) 下载失败（HTTP $($res.StatusCode)），切换下一来源..."
        continue
      }
      if (-not (Test-PeBinaryMagic -FilePath $binStage)) {
        Write-Host "[WARN] $($cand.Label) 返回内容未通过 PE 魔数 MZ 校验（可能为 HTML 错页或镜像劫持），丢弃并切换下一来源..."
        Remove-Item -LiteralPath $binStage -Force -ErrorAction SilentlyContinue
        continue
      }
      $actualSha = (Get-FileHash -LiteralPath $binStage -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($actualSha -cne $expectedSha) {
        Write-Host "[WARN] $($cand.Label) SHA-256 校验失败（期望 $expectedSha，实际 $actualSha），丢弃并切换下一来源..."
        Remove-Item -LiteralPath $binStage -Force -ErrorAction SilentlyContinue
        continue
      }
      Write-Host "[OK] PE 魔数与 SHA-256 双重校验通过（来源: $($cand.Label)）"
      $verified = $true
      break
    }
    if (-not $verified) {
      throw '所有下载源均未能通过 PE 魔数与 SHA-256 双重校验，安装已中止。'
    }

    # 第 3 步：安全原子落盘（先将旧文件迁至 .prev，遇运行中文件锁则停服务后重试，失败回滚 .prev）
    $binDir = if (-not [string]::IsNullOrWhiteSpace($env:INSTALL_BIN_DIR)) {
      $env:INSTALL_BIN_DIR
    } elseif (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
      Join-Path $env:ProgramFiles 'cfsmx-agent'
    } else {
      'C:\Program Files\cfsmx-agent'
    }
    New-Item -ItemType Directory -Path $binDir -Force | Out-Null
    $targetBin = Join-Path $binDir 'cfsmx-agent.exe'
    $prevBin = Join-Path $binDir 'cfsmx-agent.exe.prev'
    $atomicStage = Join-Path $binDir ("cfsmx-agent.exe.staging.{0}" -f $PID)
    Copy-Item -LiteralPath $binStage -Destination $atomicStage -Force

    $movedPrev = $false
    if (Test-Path -LiteralPath $targetBin -PathType Leaf) {
      if (Test-Path -LiteralPath $prevBin -PathType Leaf) {
        Remove-Item -LiteralPath $prevBin -Force -ErrorAction SilentlyContinue
      }
      try {
        Move-Item -LiteralPath $targetBin -Destination $prevBin -Force
        $movedPrev = $true
      } catch {
        Write-Host '[WARN] 旧版 cfsmx-agent.exe 正在运行或被锁定，尝试停止 cfsmx-agent 服务后重试重命名...'
        try {
          Get-Service -Name 'cfsmx-agent*' -ErrorAction SilentlyContinue | Where-Object { $_.Status -ne 'Stopped' } | Stop-Service -Force -ErrorAction SilentlyContinue
          Start-Sleep -Seconds 1
        } catch {}
        Move-Item -LiteralPath $targetBin -Destination $prevBin -Force
        $movedPrev = $true
      }
    }

    try {
      Move-Item -LiteralPath $atomicStage -Destination $targetBin -Force
    } catch {
      if ($movedPrev -and (Test-Path -LiteralPath $prevBin -PathType Leaf) -and -not (Test-Path -LiteralPath $targetBin -PathType Leaf)) {
        try { Move-Item -LiteralPath $prevBin -Destination $targetBin -Force } catch {}
      }
      if (Test-Path -LiteralPath $atomicStage -PathType Leaf) {
        Remove-Item -LiteralPath $atomicStage -Force -ErrorAction SilentlyContinue
      }
      throw
    }

    if ($movedPrev -and (Test-Path -LiteralPath $prevBin -PathType Leaf)) {
      Remove-Item -LiteralPath $prevBin -Force -ErrorAction SilentlyContinue
    }
    Write-Host "[OK] cfsmx-agent ($tag) 已原子安装至 $targetBin"
    return @{ BinaryPath = $targetBin; Channel = $finalChannel; Tag = $tag }
  } finally {
    if (Test-Path -LiteralPath $tmpDir -PathType Container) {
      Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

function Invoke-CfsmxAgentAction {
  param(
    [string]$ActionName,
    [string[]]$ForwardArgs,
    [string]$ExplicitVersion,
    [string]$Channel,
    [bool]$ChannelExplicit,
    [string]$ExplicitMirror,
    [string]$ConflictPolicy
  )

  $targetBin = ''
  $resolvedChannel = $Channel
  if ($ActionName -eq 'install') {
    $installed = Install-CfsmxAgentBinary -ExplicitVersion $ExplicitVersion -Channel $Channel -ChannelExplicit $ChannelExplicit -ExplicitMirror $ExplicitMirror
    $targetBin = $installed.BinaryPath
    $resolvedChannel = $installed.Channel
    if ($env:CFSMX_SKIP_INSTALL_RUN -eq '1') {
      Write-Host "[OK] 已跳过 Windows 服务注册（CFSMX_SKIP_INSTALL_RUN=1），可执行文件位于 $targetBin"
      return 0
    }
  } else {
    $binDir = if (-not [string]::IsNullOrWhiteSpace($env:INSTALL_BIN_DIR)) {
      $env:INSTALL_BIN_DIR
    } elseif (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
      Join-Path $env:ProgramFiles 'cfsmx-agent'
    } else {
      'C:\Program Files\cfsmx-agent'
    }
    $candidate = Join-Path $binDir 'cfsmx-agent.exe'
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
      $targetBin = $candidate
    } else {
      return Invoke-UpstreamInstaller -ForwardArgs $ForwardArgs -Proxy $ExplicitMirror
    }
  }

  # 仅 install / update 子命令允许转发 --mirror 与 --channel；
  # uninstall / status / doctor 等子命令严禁透传，且统一归一化大小写不敏感的 -Mirror / -InstallGhProxy
  $allowDownloadFlags = ($ActionName -eq 'install' -or $ActionName -eq 'update')
  $cleanArgs = New-Object System.Collections.Generic.List[string]
  $skipNext = $false
  $mirrorNext = $false
  $channelNext = $false
  $hasChannel = $false
  foreach ($a in $ForwardArgs) {
    if ($skipNext) { $skipNext = $false; continue }
    if ($mirrorNext) { $mirrorNext = $false; $cleanArgs.Add("--mirror=$a"); continue }
    if ($channelNext) { $channelNext = $false; $hasChannel = $true; $cleanArgs.Add("--channel=$a"); continue }
    if ($a -eq '--legacy-go' -or $a -eq '-LegacyGo' -or $a -like '--version=*' -or $a -like '--install-version=*' -or $a -like '-Version=*') { continue }
    if ($a -eq '--version' -or $a -eq '--install-version' -or $a -eq '-Version') { $skipNext = $true; continue }
    if ($a -like '--install-ghproxy=*' -or $a -like '-InstallGhProxy=*' -or $a -like '--mirror=*' -or $a -like '-Mirror=*') {
      if ($allowDownloadFlags) {
        $cleanArgs.Add('--mirror=' + ($a -split '=', 2)[1])
      }
      continue
    }
    if ($a -eq '--install-ghproxy' -or $a -eq '-InstallGhProxy' -or $a -eq '--mirror' -or $a -eq '-Mirror') {
      if ($allowDownloadFlags) { $mirrorNext = $true } else { $skipNext = $true }
      continue
    }
    if ($a -like '--channel=*' -or $a -like '-Channel=*') {
      if ($allowDownloadFlags) {
        $hasChannel = $true
        $cleanArgs.Add('--channel=' + ($a -split '=', 2)[1])
      }
      continue
    }
    if ($a -eq '--channel' -or $a -eq '-Channel') {
      if ($allowDownloadFlags) { $channelNext = $true } else { $skipNext = $true }
      continue
    }
    $cleanArgs.Add($a)
  }

  if ($ActionName -eq 'install') {
    if (-not [string]::IsNullOrWhiteSpace($ConflictPolicy)) {
      $cleanArgs.Add("--on-conflict=$ConflictPolicy")
    }
    if (-not $hasChannel -and -not [string]::IsNullOrWhiteSpace($resolvedChannel)) {
      $cleanArgs.Add("--channel=$resolvedChannel")
    }
  }

  & $targetBin @($cleanArgs.ToArray())
  $rc = if ($null -eq $LASTEXITCODE) { 0 } else { $LASTEXITCODE }
  if ($rc -ne 0) {
    Write-Host "[ERROR] cfsmx-agent.exe $ActionName 执行失败（退出码 $rc），请运行 `"$targetBin`" doctor 排查问题。"
  }
  return $rc
}

function Invoke-UpstreamInstaller {
  param(
    [string[]]$ForwardArgs,
    [string]$Proxy
  )

  if (-not [string]::IsNullOrWhiteSpace($env:CFSMX_UPSTREAM_SCRIPT)) {
    if (-not (Test-Path -LiteralPath $env:CFSMX_UPSTREAM_SCRIPT -PathType Leaf)) {
      throw "CFSMX_UPSTREAM_SCRIPT 不存在: $($env:CFSMX_UPSTREAM_SCRIPT)"
    }
    & $env:CFSMX_UPSTREAM_SCRIPT @ForwardArgs
    return $LASTEXITCODE
  }

  $upstreamUrl = Get-UpstreamUrl -Proxy $Proxy -FileName 'install.ps1'
  $tmpScript = Join-Path $env:TEMP ("cfsmx-upstream-{0}.ps1" -f ([Guid]::NewGuid().ToString('N')))
  try {
    Invoke-WebRequest -Uri $upstreamUrl -OutFile $tmpScript -UseBasicParsing
    if (-not (Test-Path -LiteralPath $tmpScript -PathType Leaf) -or (Get-Item -LiteralPath $tmpScript).Length -eq 0) {
      throw "官方安装脚本下载为空: $upstreamUrl"
    }
    & $tmpScript @ForwardArgs
    if ($null -eq $LASTEXITCODE) { return 0 }
    return $LASTEXITCODE
  } finally {
    if (Test-Path -LiteralPath $tmpScript -PathType Leaf) {
      Remove-Item -LiteralPath $tmpScript -Force -ErrorAction SilentlyContinue
    }
  }
}

function Invoke-DispatchInstaller {
  param(
    [string]$ActionName,
    [string[]]$ForwardArgs,
    [string]$ExplicitVersion,
    [string]$Channel,
    [bool]$ChannelExplicit,
    [string]$ExplicitMirror,
    [string]$ConflictPolicy,
    [bool]$UseLegacyGo
  )
  if (-not [string]::IsNullOrWhiteSpace($env:CFSMX_UPSTREAM_SCRIPT) -or $UseLegacyGo) {
    return Invoke-UpstreamInstaller -ForwardArgs $ForwardArgs -Proxy $ExplicitMirror
  }
  return Invoke-CfsmxAgentAction -ActionName $ActionName -ForwardArgs $ForwardArgs -ExplicitVersion $ExplicitVersion -Channel $Channel -ChannelExplicit $ChannelExplicit -ExplicitMirror $ExplicitMirror -ConflictPolicy $ConflictPolicy
}

function Test-InteractiveConsole {
  if ($env:CFSMX_NON_INTERACTIVE -eq '1') { return $false }
  try {
    return [Environment]::UserInteractive -and -not [Console]::IsInputRedirected
  } catch {
    return $false
  }
}

# ---------------------------------------------------------------------------
# 参数解析与无损过滤（剥离 --on-conflict，原样透传其余参数）
# ---------------------------------------------------------------------------

$Action = ''
$ExplicitInstance = ''
$TargetUrl = ''
$GhProxy = ''
$OnConflict = ''
$ReleaseChannel = ''
$ChannelExplicit = $false
$TargetVersion = ''
$LegacyGo = $false
$PassArgs = New-Object System.Collections.Generic.List[string]

$rawArgs = @($args)
$i = 0
while ($i -lt $rawArgs.Count) {
  $arg = [string]$rawArgs[$i]

  # PowerShell -File may split a switch at the scheme colon into two arguments.
  if ($arg -match '^(-{1,2}url|--report-url|--install-ghproxy|-InstallGhProxy|--mirror|-Mirror)=https?$' -and
      ($i + 1) -lt $rawArgs.Count -and $rawArgs[$i + 1] -like '//*') {
    $i++
    $arg = $arg + ':' + $rawArgs[$i]
  }

  if ($arg -eq '--legacy-go' -or $arg -eq '-LegacyGo') {
    $LegacyGo = $true
    $i++
    continue
  }

  if ($arg -like '--on-conflict=*') {
    $OnConflict = $arg.Substring('--on-conflict='.Length)
    $i++
    continue
  }
  if ($arg -eq '--on-conflict') {
    if (($i + 1) -lt $rawArgs.Count) {
      $OnConflict = [string]$rawArgs[$i + 1]
      $i += 2
    } else {
      $i++
    }
    continue
  }

  if ($arg -like '-instance=*' -or $arg -like '--instance=*') {
    $ExplicitInstance = ($arg -split '=', 2)[1]
    $PassArgs.Add($arg)
    $i++
    continue
  }
  if ($arg -eq '-instance' -or $arg -eq '--instance') {
    $PassArgs.Add($arg)
    if (($i + 1) -lt $rawArgs.Count) {
      $ExplicitInstance = [string]$rawArgs[$i + 1]
      $PassArgs.Add($ExplicitInstance)
      $i += 2
    } else {
      $i++
    }
    continue
  }

  if ($arg -like '--report-url=*') {
    $arg = '-url=' + ($arg -split '=', 2)[1]
  }
  if ($arg -like '-url=*' -or $arg -like '--url=*') {
    $TargetUrl = ($arg -split '=', 2)[1]
    $PassArgs.Add($arg)
    $i++
    continue
  }
  if ($arg -eq '-url' -or $arg -eq '--url') {
    $PassArgs.Add($arg)
    if (($i + 1) -lt $rawArgs.Count) {
      $TargetUrl = [string]$rawArgs[$i + 1]
      $PassArgs.Add($TargetUrl)
      $i += 2
    } else {
      $i++
    }
    continue
  }

  if ($arg -like '--install-ghproxy=*' -or $arg -like '-InstallGhProxy=*') {
    $GhProxy = ($arg -split '=', 2)[1]
    $PassArgs.Add($arg)
    $i++
    continue
  }
  if ($arg -eq '--install-ghproxy' -or $arg -eq '-InstallGhProxy') {
    $PassArgs.Add($arg)
    if (($i + 1) -lt $rawArgs.Count) {
      $GhProxy = [string]$rawArgs[$i + 1]
      $PassArgs.Add($GhProxy)
      $i += 2
    } else {
      $i++
    }
    continue
  }
  if ($arg -like '--mirror=*' -or $arg -like '-Mirror=*') {
    $GhProxy = ($arg -split '=', 2)[1]
    $PassArgs.Add("--mirror=$GhProxy")
    $i++
    continue
  }
  if ($arg -eq '--mirror' -or $arg -eq '-Mirror') {
    if (($i + 1) -lt $rawArgs.Count) {
      $GhProxy = [string]$rawArgs[$i + 1]
      $PassArgs.Add("--mirror=$GhProxy")
      $i += 2
    } else {
      $i++
    }
    continue
  }

  if ($arg -like '--channel=*' -or $arg -like '-Channel=*') {
    $ReleaseChannel = ($arg -split '=', 2)[1]
    $ChannelExplicit = $true
    $PassArgs.Add("--channel=$ReleaseChannel")
    $i++
    continue
  }
  if ($arg -eq '--channel' -or $arg -eq '-Channel') {
    if (($i + 1) -lt $rawArgs.Count) {
      $ReleaseChannel = [string]$rawArgs[$i + 1]
      $ChannelExplicit = $true
      $PassArgs.Add("--channel=$ReleaseChannel")
      $i += 2
    } else {
      $i++
    }
    continue
  }

  if ($arg -like '--version=*' -or $arg -like '--install-version=*' -or $arg -like '-Version=*') {
    $TargetVersion = ($arg -split '=', 2)[1]
    $PassArgs.Add($arg)
    $i++
    continue
  }
  if ($arg -eq '--version' -or $arg -eq '--install-version' -or $arg -eq '-Version') {
    $PassArgs.Add($arg)
    if (($i + 1) -lt $rawArgs.Count) {
      $TargetVersion = [string]$rawArgs[$i + 1]
      $PassArgs.Add($TargetVersion)
      $i += 2
    } else {
      $i++
    }
    continue
  }

  if (-not $arg.StartsWith('-') -and [string]::IsNullOrEmpty($Action)) {
    $Action = $arg
  }
  $PassArgs.Add($arg)
  $i++
}

# 优先读取 CFSMX_REPORT_URL，回退兼容旧变量 CFSM_REPORT_URL。
if ($Action -eq 'install' -and !$TargetUrl) {
  if ($env:CFSMX_REPORT_URL) {
    $TargetUrl = $env:CFSMX_REPORT_URL
    $PassArgs.Add("-url=$TargetUrl")
  } elseif ($env:CFSM_REPORT_URL) {
    $TargetUrl = $env:CFSM_REPORT_URL
    $PassArgs.Add("-url=$TargetUrl")
  }
}

if (-not [string]::IsNullOrEmpty($OnConflict) -and ($OnConflict -notin @('overwrite', 'coexist', 'abort'))) {
  Write-Error "[ERROR] 无效的 --on-conflict 参数值: $OnConflict（仅支持 overwrite|coexist|abort）"
  exit 1
}

if (-not [string]::IsNullOrEmpty($ReleaseChannel) -and ($ReleaseChannel -notin @('stable', 'beta'))) {
  Write-Error "[ERROR] 无效的 --channel 参数值: $ReleaseChannel（仅支持 stable|beta）"
  exit 1
}

# 非 install 或显式指定 -instance= 时直接执行
if ($Action -ne 'install' -or -not [string]::IsNullOrEmpty($ExplicitInstance)) {
  $rc = Invoke-DispatchInstaller -ActionName $Action -ForwardArgs $PassArgs.ToArray() -ExplicitVersion $TargetVersion -Channel $ReleaseChannel -ChannelExplicit $ChannelExplicit -ExplicitMirror $GhProxy -ConflictPolicy $OnConflict -UseLegacyGo $LegacyGo
  exit $rc
}

# ---------------------------------------------------------------------------
# 通用 N 面板全量探测状态机
# ---------------------------------------------------------------------------

$existing = Get-ExistingInstances

# 分支 A：0 个已装实例，静默直通安装默认实例
if ($existing.Count -eq 0) {
  $rc = Invoke-DispatchInstaller -ActionName $Action -ForwardArgs $PassArgs.ToArray() -ExplicitVersion $TargetVersion -Channel $ReleaseChannel -ChannelExplicit $ChannelExplicit -ExplicitMirror $GhProxy -ConflictPolicy $OnConflict -UseLegacyGo $LegacyGo
  exit $rc
}

$targetNorm = Normalize-PanelUrl $TargetUrl
$matched = $null
if (-not [string]::IsNullOrEmpty($targetNorm)) {
  foreach ($item in $existing) {
    if (-not [string]::IsNullOrEmpty($item.NormUrl) -and $item.NormUrl -ceq $targetNorm) {
      $matched = $item
      break
    }
  }
}

# 分支 B：目标面板 URL 命中现有实例（默认或命名实例），原地更新
if ($null -ne $matched) {
  if ([string]::IsNullOrEmpty($matched.Name)) {
    Write-Host '[INFO] 检测到目标面板已连接到实例 cf-probe，正在原地更新配置（其余面板不受影响）'
  } else {
    Write-Host "[INFO] 检测到目标面板已连接到实例 cf-probe-$($matched.Name)，正在原地更新配置（其余面板不受影响）"
    $PassArgs.Add("-instance=$($matched.Name)")
  }
  $rc = Invoke-DispatchInstaller -ActionName $Action -ForwardArgs $PassArgs.ToArray() -ExplicitVersion $TargetVersion -Channel $ReleaseChannel -ChannelExplicit $ChannelExplicit -ExplicitMirror $GhProxy -ConflictPolicy $OnConflict -UseLegacyGo $LegacyGo
  exit $rc
}

# 分支 C：目标面板不在已有列表中，且本机已连 K >= 1 个其他面板
$suggestedName = Get-SuggestedUniqueInstanceName -Instances $existing -TargetUrl $TargetUrl
$coexistName = ''

Write-Host ''
Write-Host "[INFO] 检测到本机已连接 $($existing.Count) 个其他面板实例："
Write-InstanceList -Instances $existing
Write-Host ("本次目标面板 URL: {0}" -f $(if ([string]::IsNullOrWhiteSpace($TargetUrl)) { '(未指定)' } else { $TargetUrl }))

if ($OnConflict -eq 'overwrite') {
  Write-Host '[INFO] 按 --on-conflict=overwrite 覆盖默认实例 (cf-probe)，其余已共存实例保持不变'
} elseif ($OnConflict -eq 'coexist') {
  $coexistName = $suggestedName
  Write-Host "[INFO] 按 --on-conflict=coexist 并行新增独立实例 cf-probe-$coexistName"
} elseif ($OnConflict -eq 'abort') {
  Write-Host '[INFO] 检测到已有其他面板连接，按 --on-conflict=abort 已取消安装'
  exit 0
} elseif (Test-InteractiveConsole) {
  Write-Host ''
  Write-Host '请选择安装方式：'
  Write-Host '  [1] 覆盖默认实例 (cf-probe)（默认）—— 替换默认面板，其余已共存实例保持不变'
  Write-Host "  [2] 并行新增一个面板连接（多面板共存）—— 保留全部现有 $($existing.Count) 个面板，以独立实例 cf-probe-$suggestedName 并行上报"
  Write-Host '  [0] 取消安装'

  while ($true) {
    $choice = (Read-Host '请输入选项 [1/2/0]（直接回车默认 1）').Trim()
    if ([string]::IsNullOrEmpty($choice) -or $choice -eq '1') {
      Write-Host '[INFO] 已选择 [1] 覆盖默认实例 (cf-probe)'
      break
    } elseif ($choice -eq '0') {
      Write-Host '[INFO] 已取消安装，现有面板未受影响'
      exit 0
    } elseif ($choice -eq '2') {
      while ($true) {
        $custom = (Read-Host "请输入新实例短名（直接回车使用 $suggestedName，仅限小写字母/数字/_/-，最长 32 位）").Trim()
        if ([string]::IsNullOrEmpty($custom)) {
          $coexistName = $suggestedName
          break
        }
        if (-not (Test-ValidInstanceName $custom)) {
          Write-Host '[WARN] 实例名不合法：必须以小写字母或数字开头，仅允许小写字母、数字、_、-，且不超过 32 位，请重试。'
          continue
        }
        if (Test-InstanceExists -Instances $existing -Candidate $custom) {
          Write-Host "[WARN] 实例 cf-probe-$custom 已存在，请换一个名称。"
          continue
        }
        $coexistName = $custom
        break
      }
      Write-Host "[INFO] 已选择 [2] 多面板共存，将创建独立实例 cf-probe-$coexistName"
      break
    } else {
      Write-Host "[WARN] 无效选项 `"$choice`"，请输入 1、2 或 0。"
    }
  }
} else {
  Write-Host '[WARN] 当前无交互终端，将执行默认操作 [1] 覆盖默认实例 (cf-probe)。如需无交互多面板共存，请追加 --on-conflict=coexist 或 -instance=<名称>。'
}

if (-not [string]::IsNullOrEmpty($coexistName)) {
  $PassArgs.Add("-instance=$coexistName")
}

$exitCode = Invoke-DispatchInstaller -ActionName $Action -ForwardArgs $PassArgs.ToArray() -ExplicitVersion $TargetVersion -Channel $ReleaseChannel -ChannelExplicit $ChannelExplicit -ExplicitMirror $GhProxy -ConflictPolicy $OnConflict -UseLegacyGo $LegacyGo
if ($exitCode -ne 0) {
  exit $exitCode
}

if (-not [string]::IsNullOrEmpty($coexistName)) {
  $after = Get-ExistingInstances
  if (-not (Test-InstanceExists -Instances $after -Candidate $coexistName)) {
    $after.Add([PSCustomObject]@{
      Name    = $coexistName
      Label   = "cfsmx-agent-$coexistName"
      RawUrl  = $TargetUrl
      NormUrl = $targetNorm
    })
  }

  Write-Host ''
  Write-Host '=================================================================='
  Write-Host "[OK] 多面板共存实例 cfsmx-agent-$coexistName 安装完成！"
  Write-Host "当前本机全部已连接面板（共 $($after.Count) 个实例）："
  Write-InstanceList -Instances $after
  if ($after.Count -ge 3) {
    Write-Host "[提示] 当前本机共运行 $($after.Count) 个探针实例（约 ~12 MB 内存/实例），各自独立上报互不干扰。"
  }

  $upstreamPs1 = Get-UpstreamUrl -Proxy $GhProxy -FileName 'install.ps1'
  $proxyFlag = if (-not [string]::IsNullOrWhiteSpace($GhProxy)) { " --install-ghproxy=$(Quote-PsSingle $GhProxy)" } else { '' }
  $quotedUrl = Quote-PsSingle $upstreamPs1

  Write-Host ''
  Write-Host '卸载参考命令：'
  Write-Host "  仅卸载本实例 (cfsmx-agent): cfsmx-agent.exe uninstall --instance=$coexistName"
  Write-Host "  仅卸载旧探针 (cf-probe)   : `$script = `"`$env:TEMP\install-cf-probe.ps1`"; Invoke-WebRequest -Uri $quotedUrl -OutFile `$script -UseBasicParsing; PowerShell -ExecutionPolicy Bypass -File `$script uninstall -instance=$coexistName$proxyFlag"
  Write-Host "  卸载全部旧探针            : `$script = `"`$env:TEMP\install-cf-probe.ps1`"; Invoke-WebRequest -Uri $quotedUrl -OutFile `$script -UseBasicParsing; PowerShell -ExecutionPolicy Bypass -File `$script uninstall --all$proxyFlag"
  Write-Host '=================================================================='
}

exit 0
