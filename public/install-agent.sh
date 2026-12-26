#!/bin/sh
# CFSMX 通用多面板（N 面板）智能安装与容灾引导脚本（严格 POSIX sh）
# 默认安装自研 Rust 跨平台探针 tanpengsccd/cfsmx-agent：
#   - 方案 A 三重容灾：显式 --mirror/--install-ghproxy -> GitHub 直连重试 -> 内置公共加速源自动回退
#   - 内容完整性双重硬校验：ELF/Mach-O 文件头魔数 + checksums.txt SHA-256 逐字节校验（防 503 HTML 错页与劫持）
#   - 自动无缝迁移同面板旧 cf-probe（保留 SERVER_ID 与月流量），支持 --legacy-go 回退旧 Go 探针
# 源码明文可审计，零外部依赖，兼容 Debian dash / Alpine & OpenWrt ash / Synology / macOS。

set -e

CFSMX_AGENT_REPO="${CFSMX_AGENT_REPO:-tanpengsccd/cfsmx-agent}"
CFSMX_GITHUB_BASE="${CFSMX_GITHUB_BASE:-https://github.com}"
CFSMX_GITHUB_API_BASE="${CFSMX_GITHUB_API_BASE:-https://api.github.com}"
CFSMX_FALLBACK_MIRRORS="${CFSMX_FALLBACK_MIRRORS-https://gh-proxy.org https://hk.gh-proxy.org}"
CFSMX_RETRY_MAX="${CFSMX_RETRY_MAX:-3}"
CFSMX_RETRY_SLEEP_SEC="${CFSMX_RETRY_SLEEP_SEC:-2}"
CFSMX_CONNECT_TIMEOUT="${CFSMX_CONNECT_TIMEOUT:-8}"
CFSMX_MAX_TIME="${CFSMX_MAX_TIME:-45}"

UPSTREAM_RAW_BASE="https://raw.githubusercontent.com/huilang-me/cfsm-agent/main"
TAB_CHAR=$(printf '\t')
CR_CHAR=$(printf '\r')
DEFAULT_SENTINEL="__DEFAULT__"

ACTION=""
EXPLICIT_INSTANCE=""
TARGET_URL=""
GH_PROXY=""
ON_CONFLICT=""
RELEASE_CHANNEL=""
CHANNEL_EXPLICIT=0
TARGET_VERSION=""
LEGACY_GO=0

# ---------------------------------------------------------------------------
# 工具函数（严格 POSIX sh，不使用 bashisms / local / 数组 / eval）
# ---------------------------------------------------------------------------

strip_trailing_slashes() {
  _sts_val=$1
  while :; do
    case "$_sts_val" in
      */) _sts_val=${_sts_val%/} ;;
      *) break ;;
    esac
  done
  printf '%s' "$_sts_val"
}

trim_and_unquote() {
  _tu_val=$(printf '%s' "$1" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
  case "$_tu_val" in
    \"*\")
      _tu_val=${_tu_val#\"}
      _tu_val=${_tu_val%\"}
      ;;
    \'*\')
      _tu_val=${_tu_val#\'}
      _tu_val=${_tu_val%\'}
      ;;
  esac
  printf '%s' "$_tu_val" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'
}

normalize_url() {
  _nu_raw=$(trim_and_unquote "$1")
  _nu_raw=$(strip_trailing_slashes "$_nu_raw")
  case "$_nu_raw" in
    *://*)
      _nu_scheme=${_nu_raw%%://*}
      _nu_rest=${_nu_raw#*://}
      case "$_nu_rest" in
        */*)
          _nu_auth=${_nu_rest%%/*}
          _nu_path="/${_nu_rest#*/}"
          ;;
        *)
          _nu_auth=$_nu_rest
          _nu_path=""
          ;;
      esac
      _nu_prefix=$(printf '%s://%s' "$_nu_scheme" "$_nu_auth" | tr 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' 'abcdefghijklmnopqrstuvwxyz')
      printf '%s%s' "$_nu_prefix" "$_nu_path"
      ;;
    *)
      printf '%s' "$_nu_raw"
      ;;
  esac
}

is_valid_instance_name() {
  _iv_name=$1
  [ -n "$_iv_name" ] || return 1
  [ "${#_iv_name}" -le 32 ] || return 1
  case "$_iv_name" in
    [abcdefghijklmnopqrstuvwxyz0123456789]*) ;;
    *) return 1 ;;
  esac
  case "$_iv_name" in
    *[!abcdefghijklmnopqrstuvwxyz0123456789_-]*) return 1 ;;
  esac
  return 0
}

sanitize_slug() {
  _ss_val=$(printf '%s' "$1" | tr 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' 'abcdefghijklmnopqrstuvwxyz')
  _ss_val=$(printf '%s' "$_ss_val" | sed -e 's/[^a-z0-9_-]/-/g' -e 's/--*/-/g' -e 's/^[-_]*//' -e 's/[-_]*$//')
  if [ -z "$_ss_val" ]; then
    printf '%s' "panel"
    return
  fi
  case "$_ss_val" in
    [abcdefghijklmnopqrstuvwxyz0123456789]*) ;;
    *) _ss_val="p-${_ss_val}" ;;
  esac
  _ss_val=$(printf '%s' "$_ss_val" | cut -c 1-28 | sed -e 's/[-_]*$//')
  if [ -z "$_ss_val" ]; then
    printf '%s' "panel"
    return
  fi
  printf '%s' "$_ss_val"
}

is_generic_subdomain() {
  case "$1" in
    www|panel|monitor|status|cfsm|cfsmx|app|api|probe|tz|vps|server|node|dash|dashboard)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

is_common_tld_segment() {
  case "$1" in
    com|net|org|io|dev|cn|co|me|xyz|top|cc|work|site|app|cloud|info|biz|tv|uk|jp|de|fr|us|workers|pages)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

derive_base_slug_from_url() {
  _db_url=$(normalize_url "$1")
  _db_host=${_db_url#*://}
  _db_host=${_db_host%%/*}
  _db_host=${_db_host#*@}

  # 去除 IPv6 方括号或端口
  case "$_db_host" in
    \[*\]*)
      _db_host=${_db_host#\[}
      _db_host=${_db_host%%\]*}
      ;;
    *:*)
      _db_host=${_db_host%%:*}
      ;;
  esac

  if [ -z "$_db_host" ]; then
    printf '%s' "panel"
    return
  fi

  # 纯 IPv4 或 IPv6
  case "$_db_host" in
    *[!0123456789.]*)
      case "$_db_host" in
        *:*)
          _db_slug=$(sanitize_slug "ip-${_db_host}")
          printf '%s' "$_db_slug"
          return
          ;;
      esac
      ;;
    *)
      _db_slug=$(sanitize_slug "ip-${_db_host}")
      printf '%s' "$_db_slug"
      return
      ;;
  esac

  # 域名：优先第一段，若为泛用前缀则尝试下一段（非 TLD）
  _db_first=${_db_host%%.*}
  _db_rest=""
  case "$_db_host" in
    *.*) _db_rest=${_db_host#*.} ;;
  esac

  _db_pick="$_db_first"
  if is_generic_subdomain "$_db_first" && [ -n "$_db_rest" ]; then
    _db_second=${_db_rest%%.*}
    if [ -n "$_db_second" ] && ! is_common_tld_segment "$_db_second"; then
      if is_generic_subdomain "$_db_second"; then
        case "$_db_rest" in
          *.*)
            _db_rest2=${_db_rest#*.}
            _db_third=${_db_rest2%%.*}
            if [ -n "$_db_third" ] && ! is_common_tld_segment "$_db_third"; then
              _db_pick="$_db_third"
            else
              _db_pick="$_db_second"
            fi
            ;;
          *)
            _db_pick="$_db_second"
            ;;
        esac
      else
        _db_pick="$_db_second"
      fi
    fi
  fi

  sanitize_slug "$_db_pick"
}

read_worker_url_from_conf() {
  _rw_conf=$1
  _rw_found=""
  while IFS= read -r _rw_line || [ -n "$_rw_line" ]; do
    _rw_line=$(printf '%s' "$_rw_line" | tr -d '\r')
    case "$_rw_line" in
      ""|\#*) continue ;;
      WORKER_URL=*|*" WORKER_URL="*|*"${TAB_CHAR}WORKER_URL="*)
        _rw_found=${_rw_line#*WORKER_URL=}
        break
        ;;
    esac
  done < "$_rw_conf"
  trim_and_unquote "$_rw_found"
}

build_upstream_url() {
  _bu_file=$1
  if [ -n "$GH_PROXY" ]; then
    _bu_proxy=$(strip_trailing_slashes "$GH_PROXY")
    printf '%s/%s/%s' "$_bu_proxy" "$UPSTREAM_RAW_BASE" "$_bu_file"
  else
    printf '%s/%s' "$UPSTREAM_RAW_BASE" "$_bu_file"
  fi
}

quote_single_posix() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

# ---------------------------------------------------------------------------
# 实例路径解析与全量扫描（兼容 cf-probe 与 cfsmx-agent）
# ---------------------------------------------------------------------------

resolve_config_scope() {
  UID_NUM=$(id -u 2>/dev/null || echo 1)
  OS_NAME=$(uname -s 2>/dev/null || echo Linux)

  if [ -n "${CFSMX_CONFIG_BASE_DIR:-}" ]; then
    CONFIG_BASE="$CFSMX_CONFIG_BASE_DIR"
    if [ -n "${CFSMX_CONFIG_PREFIX:-}" ]; then
      CONFIG_PREFIX="$CFSMX_CONFIG_PREFIX"
    else
      CONFIG_PREFIX="cf-probe"
    fi
    IS_CUSTOM_BASE=1
    return
  fi

  IS_CUSTOM_BASE=0
  if [ "$UID_NUM" -eq 0 ]; then
    if [ "$OS_NAME" = "Darwin" ]; then
      CONFIG_BASE="/usr/local/etc"
    else
      CONFIG_BASE="/etc/config"
    fi
    CONFIG_PREFIX="cf-probe"
  else
    CONFIG_BASE="${HOME:-/tmp}"
    CONFIG_PREFIX=".cf-probe"
  fi
}

check_cross_scope_hint() {
  [ "$IS_CUSTOM_BASE" -eq 0 ] || return 0
  _cch_found=0
  if [ "$UID_NUM" -eq 0 ]; then
    for _cch_f in /home/*/.cf-probe/config.conf /home/*/.cf-probe-*/config.conf /home/*/.config/cfsmx-agent/config.conf; do
      if [ -f "$_cch_f" ]; then
        _cch_found=1
        break
      fi
    done
  else
    if [ "$OS_NAME" = "Darwin" ]; then
      for _cch_f in /usr/local/etc/cf-probe/config.conf /usr/local/etc/cf-probe-*/config.conf /usr/local/etc/cfsmx-agent/config.conf; do
        if [ -f "$_cch_f" ]; then
          _cch_found=1
          break
        fi
      done
    else
      for _cch_f in /etc/config/cf-probe/config.conf /etc/config/cf-probe-*/config.conf /etc/cfsmx-agent/config.conf; do
        if [ -f "$_cch_f" ]; then
          _cch_found=1
          break
        fi
      done
    fi
  fi
  if [ "$_cch_found" -eq 1 ]; then
    printf '%s\n' "[INFO] 检测到其他用户作用域下存在探针实例，将并行独立运行"
  fi
}

add_scanned_instance() {
  _asi_name=$1
  _asi_raw=$2
  _asi_norm=$(normalize_url "$_asi_raw")
  if instance_exists "$_asi_name"; then
    return 0
  fi
  _asi_entry="${_asi_name}|${_asi_raw}|${_asi_norm}"
  if [ -n "$FOUND_INSTANCES" ]; then
    FOUND_INSTANCES="${FOUND_INSTANCES}
${_asi_entry}"
  else
    FOUND_INSTANCES="${_asi_entry}"
  fi
  FOUND_COUNT=$((FOUND_COUNT + 1))
  if [ "$_asi_name" = "$DEFAULT_SENTINEL" ]; then
    HAS_DEFAULT_INSTANCE=1
  fi
}

scan_prefix_dir() {
  _spd_base=$1
  _spd_prefix=$2

  _spd_default_conf="${_spd_base}/${_spd_prefix}/config.conf"
  if [ -f "$_spd_default_conf" ]; then
    _spd_raw=$(read_worker_url_from_conf "$_spd_default_conf")
    add_scanned_instance "$DEFAULT_SENTINEL" "$_spd_raw"
  fi

  for _spd_dir in "${_spd_base}/${_spd_prefix}-"*; do
    [ -d "$_spd_dir" ] || continue
    [ -f "${_spd_dir}/config.conf" ] || continue
    _spd_suffix=${_spd_dir#"${_spd_base}/${_spd_prefix}-"}
    if [ "$_spd_prefix" = "cf-probe" ] || [ "$_spd_prefix" = ".cf-probe" ]; then
      [ -f "${_spd_dir}/.instance" ] || continue
      _spd_inst=$(head -n 1 "${_spd_dir}/.instance" 2>/dev/null | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
      [ -n "$_spd_inst" ] || continue
      [ "$_spd_inst" = "$_spd_suffix" ] || continue
    else
      _spd_inst="$_spd_suffix"
    fi
    is_valid_instance_name "$_spd_inst" || continue
    _spd_raw=$(read_worker_url_from_conf "${_spd_dir}/config.conf")
    add_scanned_instance "$_spd_inst" "$_spd_raw"
  done
}

scan_instances() {
  FOUND_INSTANCES=""
  FOUND_COUNT=0
  HAS_DEFAULT_INSTANCE=0

  scan_prefix_dir "$CONFIG_BASE" "$CONFIG_PREFIX"

  # 同步扫描自研 Rust 探针 cfsmx-agent 默认配置目录
  if [ "$IS_CUSTOM_BASE" -eq 0 ]; then
    if [ "$UID_NUM" -eq 0 ]; then
      if [ "$OS_NAME" = "Darwin" ]; then
        scan_prefix_dir "/usr/local/etc" "cfsmx-agent"
      else
        scan_prefix_dir "/etc" "cfsmx-agent"
      fi
    else
      scan_prefix_dir "${HOME:-/tmp}/.config" "cfsmx-agent"
    fi
  fi
}

# 命中返回：默认实例输出 "__DEFAULT__"，命名实例输出 "<name>"，未命中输出空串
find_matching_instance_by_url() {
  _fm_target=$1
  [ -n "$_fm_target" ] || return 0
  [ -n "$FOUND_INSTANCES" ] || return 0
  printf '%s\n' "$FOUND_INSTANCES" | while IFS='|' read -r _fm_name _fm_raw _fm_norm; do
    if [ -n "$_fm_norm" ] && [ "$_fm_norm" = "$_fm_target" ]; then
      printf '%s' "$_fm_name"
      break
    fi
  done
}

instance_exists() {
  _ie_target=$1
  [ -n "$_ie_target" ] || return 1
  [ -n "$FOUND_INSTANCES" ] || return 1
  printf '%s\n' "$FOUND_INSTANCES" | {
    while IFS='|' read -r _ie_name _ie_raw _ie_norm; do
      if [ "$_ie_name" = "$_ie_target" ]; then
        exit 0
      fi
    done
    exit 1
  }
}

suggest_unique_instance_name() {
  _su_base=$(derive_base_slug_from_url "$1")
  if ! instance_exists "$_su_base"; then
    printf '%s' "$_su_base"
    return
  fi
  _su_idx=2
  while :; do
    _su_suffix="-${_su_idx}"
    _su_max_base=$((32 - ${#_su_suffix}))
    _su_trimmed=$(printf '%s' "$_su_base" | cut -c "1-${_su_max_base}")
    _su_trimmed=$(printf '%s' "$_su_trimmed" | sed -e 's/[-_]*$//')
    [ -n "$_su_trimmed" ] || _su_trimmed="p"
    _su_cand="${_su_trimmed}${_su_suffix}"
    if ! instance_exists "$_su_cand"; then
      printf '%s' "$_su_cand"
      return
    fi
    _su_idx=$((_su_idx + 1))
  done
}

print_instance_list() {
  _pi_list=$1
  _pi_idx=1
  printf '%s\n' "$_pi_list" | while IFS='|' read -r _pi_name _pi_raw _pi_norm; do
    if [ "$_pi_name" = "$DEFAULT_SENTINEL" ]; then
      _pi_label="cf-probe（默认）"
    else
      _pi_label="cf-probe-${_pi_name}"
    fi
    _pi_url_disp=${_pi_raw:-"(未知面板 URL)"}
    printf '  %d. %-24s -> %s\n' "$_pi_idx" "$_pi_label" "$_pi_url_disp"
    _pi_idx=$((_pi_idx + 1))
  done
}

# ---------------------------------------------------------------------------
# 方案 A：自研 Rust 探针 cfsmx-agent 多源容灾下载、双重硬校验与原子安装
# ---------------------------------------------------------------------------

detect_rust_platform() {
  _drp_os_raw="${CFSMX_TEST_OS:-$(uname -s 2>/dev/null || echo Linux)}"
  _drp_arch_raw="${CFSMX_TEST_ARCH:-$(uname -m 2>/dev/null || echo x86_64)}"

  case "$_drp_os_raw" in
    Linux|linux) TARGET_OS="linux" ;;
    Darwin|darwin) TARGET_OS="darwin" ;;
    *)
      printf '%s\n' "[ERROR] 当前系统暂不支持自动安装 cfsmx-agent: $_drp_os_raw（可使用 --legacy-go 或查看文档）" >&2
      return 1
      ;;
  esac

  case "$_drp_arch_raw" in
    x86_64|amd64|x64) TARGET_ARCH="amd64" ;;
    aarch64|arm64) TARGET_ARCH="arm64" ;;
    armv7l|armv7|armhf)
      if [ "$TARGET_OS" = "linux" ]; then
        TARGET_ARCH="armv7"
      else
        printf '%s\n' "[ERROR] macOS 不支持架构: $_drp_arch_raw" >&2
        return 1
      fi
      ;;
    *)
      printf '%s\n' "[ERROR] 不支持的 CPU 架构: $_drp_arch_raw" >&2
      return 1
      ;;
  esac

  ASSET_NAME="cfsmx-agent-${TARGET_OS}-${TARGET_ARCH}"
}

http_fetch_once() {
  # $1=url, $2=dest_file -> outputs HTTP status code on stdout (000 on transport error)
  _hf_url=$1
  _hf_dest=$2
  rm -f "$_hf_dest"
  if command -v curl >/dev/null 2>&1; then
    _hf_code=$(curl -sSL \
      --connect-timeout "$CFSMX_CONNECT_TIMEOUT" \
      --max-time "$CFSMX_MAX_TIME" \
      -A "cfsmx-installer/2.0" \
      -o "$_hf_dest" \
      -w '%{http_code}' \
      "$_hf_url" 2>/dev/null || printf '000')
    printf '%s' "$_hf_code"
    return 0
  elif command -v wget >/dev/null 2>&1; then
    if wget -q -T "$CFSMX_MAX_TIME" -U "cfsmx-installer/2.0" -O "$_hf_dest" "$_hf_url" 2>/dev/null; then
      printf '200'
    else
      printf '000'
    fi
    return 0
  else
    printf '%s\n' "[ERROR] 未找到 curl 或 wget，无法下载探针" >&2
    return 1
  fi
}

http_fetch_with_retry() {
  # $1=url, $2=dest_file, $3=max_attempts -> sets LAST_HTTP_CODE; returns 0 on HTTP 2xx
  _hfr_url=$1
  _hfr_dest=$2
  _hfr_max=${3:-1}
  _hfr_try=1
  LAST_HTTP_CODE="000"
  while [ "$_hfr_try" -le "$_hfr_max" ]; do
    LAST_HTTP_CODE=$(http_fetch_once "$_hfr_url" "$_hfr_dest")
    case "$LAST_HTTP_CODE" in
      200|201|206)
        if [ -s "$_hfr_dest" ]; then
          return 0
        fi
        LAST_HTTP_CODE="000"
        ;;
      404)
        return 1
        ;;
    esac
    if [ "$_hfr_try" -lt "$_hfr_max" ]; then
      printf '[WARN] 拉取 %s 返回 HTTP %s，%s 秒后重试（第 %d/%d 次）...\n' \
        "$_hfr_url" "$LAST_HTTP_CODE" "$CFSMX_RETRY_SLEEP_SEC" "$((_hfr_try + 1))" "$_hfr_max" >&2
      if [ "$CFSMX_RETRY_SLEEP_SEC" -gt 0 ] 2>/dev/null; then
        sleep "$CFSMX_RETRY_SLEEP_SEC"
      fi
    fi
    _hfr_try=$((_hfr_try + 1))
  done
  return 1
}

apply_mirror_prefix() {
  _amp_mirror=$(strip_trailing_slashes "$1")
  _amp_url=$2
  if [ -n "$_amp_mirror" ]; then
    printf '%s/%s' "$_amp_mirror" "$_amp_url"
  else
    printf '%s' "$_amp_url"
  fi
}

is_valid_mirror_url() {
  _im_val=$1
  [ -n "$_im_val" ] || return 0
  case "$_im_val" in
    *"|"*|*" "*|*"${TAB_CHAR}"*|*"${CR_CHAR}"*|*"
"*)
      return 1
      ;;
  esac
  case "$_im_val" in
    http://*|https://*) return 0 ;;
    *) return 1 ;;
  esac
}

# 生成换行分隔的候选下载源列表：
# 每行格式: "<is_direct>|<attempts>|<label>|<url>"
build_candidate_urls() {
  _bcu_github_url=$1
  _bcu_explicit=$(strip_trailing_slashes "$GH_PROXY")
  if [ -n "$_bcu_explicit" ] && is_valid_mirror_url "$_bcu_explicit"; then
    printf '0|2|显式镜像 %s|%s\n' "$_bcu_explicit" "$(apply_mirror_prefix "$_bcu_explicit" "$_bcu_github_url")"
  fi
  printf '1|%s|GitHub 直连|%s\n' "$CFSMX_RETRY_MAX" "$_bcu_github_url"
  for _bcu_fb in $CFSMX_FALLBACK_MIRRORS; do
    _bcu_clean=$(strip_trailing_slashes "$_bcu_fb")
    [ -n "$_bcu_clean" ] || continue
    is_valid_mirror_url "$_bcu_clean" || continue
    [ "$_bcu_clean" = "$_bcu_explicit" ] && continue
    printf '0|1|公共加速源 %s|%s\n' "$_bcu_clean" "$(apply_mirror_prefix "$_bcu_clean" "$_bcu_github_url")"
  done
}

extract_first_non_draft_tag() {
  # 从 GitHub Releases JSON（单对象或数组）中提取第一个非 draft 的 tag_name（100% 兼容 BSD/BusyBox/mawk/gawk）
  _eft_file=$1
  _eft_want_stable=$2
  awk -v want_stable="$_eft_want_stable" '
    { buf = buf " " $0 }
    END {
      while (match(buf, /"tag_name"[ \t]*:[ \t]*"[^"]+"/)) {
        seg = substr(buf, RSTART, RLENGTH)
        buf = substr(buf, RSTART + RLENGTH)
        tag = seg
        sub(/^"tag_name"[ \t]*:[ \t]*"/, "", tag)
        sub(/"$/, "", tag)
        next_pos = index(buf, "\"tag_name\"")
        chunk = (next_pos > 0) ? substr(buf, 1, next_pos - 1) : buf
        is_draft = (chunk ~ /"draft"[ \t]*:[ \t]*true/)
        is_pre = (chunk ~ /"prerelease"[ \t]*:[ \t]*true/)
        if (is_draft) continue
        if (want_stable == "1" && is_pre) continue
        if (tag != "") {
          print tag
          exit 0
        }
      }
    }
  ' "$_eft_file"
}

resolve_cfsmx_tag() {
  _rct_tmp=$1
  if [ -n "$TARGET_VERSION" ] && [ "$TARGET_VERSION" != "latest" ]; then
    case "$TARGET_VERSION" in
      v*) RESOLVED_TAG="$TARGET_VERSION" ;;
      *) RESOLVED_TAG="v${TARGET_VERSION}" ;;
    esac
    return 0
  fi

  _rct_ch="${RELEASE_CHANNEL:-stable}"
  _rct_api_base=$(strip_trailing_slashes "$CFSMX_GITHUB_API_BASE")

  if [ "$_rct_ch" = "beta" ]; then
    _rct_api_url="${_rct_api_base}/repos/${CFSMX_AGENT_REPO}/releases?per_page=20"
    _rct_cands=$(build_candidate_urls "$_rct_api_url")
    _rct_found=""
    printf '%s\n' "$_rct_cands" | while IFS='|' read -r _rct_direct _rct_att _rct_lbl _rct_u; do
      [ -n "$_rct_u" ] || continue
      if http_fetch_with_retry "$_rct_u" "$_rct_tmp" "$_rct_att"; then
        _rct_t=$(extract_first_non_draft_tag "$_rct_tmp" "0")
        if [ -n "$_rct_t" ]; then
          printf '%s' "$_rct_t"
          exit 0
        fi
      fi
    done > "${_rct_tmp}.tag" || true
    RESOLVED_TAG=$(cat "${_rct_tmp}.tag" 2>/dev/null || true)
    rm -f "${_rct_tmp}.tag"
    if [ -n "$RESOLVED_TAG" ]; then
      return 0
    fi
    printf '%s\n' "[ERROR] 无法解析 cfsmx-agent Beta 预发布版本，请检查网络或显式指定 --version=v0.1.0-beta.1" >&2
    return 1
  fi

  # stable 通道：优先请求 /releases/latest；仅当 GitHub 直连返回 404 时才判定尚无稳定版
  _rct_latest_url="${_rct_api_base}/repos/${CFSMX_AGENT_REPO}/releases/latest"
  _rct_cands=$(build_candidate_urls "$_rct_latest_url")
  _rct_saw_404=0
  : > "${_rct_tmp}.tag"
  : > "${_rct_tmp}.404"
  printf '%s\n' "$_rct_cands" | while IFS='|' read -r _rct_direct _rct_att _rct_lbl _rct_u; do
    [ -n "$_rct_u" ] || continue
    if http_fetch_with_retry "$_rct_u" "$_rct_tmp" "$_rct_att"; then
      _rct_t=$(extract_first_non_draft_tag "$_rct_tmp" "1")
      if [ -n "$_rct_t" ]; then
        printf '%s' "$_rct_t" > "${_rct_tmp}.tag"
        exit 0
      fi
    elif [ "$LAST_HTTP_CODE" = "404" ]; then
      if [ "$_rct_direct" = "1" ]; then
        printf '1' > "${_rct_tmp}.404"
        exit 0
      fi
      printf '[WARN] %s 对 /releases/latest 返回 HTTP 404（镜像可能不支持代理 GitHub API），继续尝试下一来源...\n' "$_rct_lbl" >&2
    fi
  done || true
  RESOLVED_TAG=$(cat "${_rct_tmp}.tag" 2>/dev/null || true)
  if [ -s "${_rct_tmp}.404" ]; then
    _rct_saw_404=1
  fi
  rm -f "${_rct_tmp}.tag" "${_rct_tmp}.404"
  if [ -n "$RESOLVED_TAG" ]; then
    return 0
  fi

  if [ "$_rct_saw_404" -eq 1 ]; then
    if [ "$CHANNEL_EXPLICIT" -eq 1 ]; then
      printf '%s\n' "[ERROR] 仓库 ${CFSMX_AGENT_REPO} 尚未发布正式稳定版（/releases/latest 返回 404）。请传入 --channel=beta 或 --version=v0.1.0-beta.1 安装最新预发布版。" >&2
      return 1
    fi
    printf '%s\n' "[WARN] 仓库 ${CFSMX_AGENT_REPO} 尚未发布正式稳定版，正在自动回退至最新 Beta 预发布版（可显式传入 --channel=beta 或 --version=...）"
    RELEASE_CHANNEL="beta"
    resolve_cfsmx_tag "$_rct_tmp"
    return $?
  fi

  printf '%s\n' "[ERROR] 无法获取 ${CFSMX_AGENT_REPO} 最新版本信息，请检查网络或使用 --mirror=<加速源> / --version=<版本号>" >&2
  return 1
}

file_looks_like_html() {
  _flh_head=$(head -c 256 "$1" 2>/dev/null | tr 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' 'abcdefghijklmnopqrstuvwxyz')
  case "$_flh_head" in
    *"<!doctype"*|*"<html"*|*"<head"*|*"<body"*) return 0 ;;
    *) return 1 ;;
  esac
}

lookup_sha256_in_checksums() {
  _lsc_file=$1
  _lsc_asset=$2
  [ -s "$_lsc_file" ] || return 1
  if file_looks_like_html "$_lsc_file"; then
    return 1
  fi
  awk -v target="$_lsc_asset" '
    /^[[:space:]]*$/ || /^[[:space:]]*#/ { next }
    {
      h = tolower($1);
      n = $2;
      sub(/^\*/, "", n);
      if (n == target && length(h) == 64 && h ~ /^[0-9a-f]+$/) {
        print h;
        exit 0;
      }
    }
  ' "$_lsc_file"
}

compute_file_sha256() {
  _cfs_file=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$_cfs_file" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$_cfs_file" | awk '{print tolower($1)}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$_cfs_file" | awk '{print tolower($NF)}'
  else
    printf '%s\n' "[ERROR] 系统缺少 sha256sum / shasum / openssl，无法校验二进制完整性" >&2
    return 1
  fi
}

validate_binary_magic() {
  _vbm_file=$1
  _vbm_os=$2
  _vbm_arch=$3

  if [ ! -s "$_vbm_file" ]; then
    return 1
  fi

  _vbm_hex=$(od -An -tx1 -N 20 "$_vbm_file" 2>/dev/null | tr -d ' \t\r\n' | tr 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' 'abcdefghijklmnopqrstuvwxyz')
  _vbm_magic4=$(printf '%s' "$_vbm_hex" | cut -c 1-8)

  if [ "$_vbm_os" = "linux" ]; then
    # 必须为完整 ELF 头（>= 20 字节），校验魔数 \x7fELF (7f454c46) 与 e_machine 架构字节
    [ "$_vbm_magic4" = "7f454c46" ] || return 1
    [ "${#_vbm_hex}" -ge 40 ] || return 1
    _vbm_emach=$(printf '%s' "$_vbm_hex" | cut -c 37-40)
    case "$_vbm_arch" in
      amd64) [ "$_vbm_emach" = "3e00" ] || return 1 ;;
      arm64) [ "$_vbm_emach" = "b700" ] || return 1 ;;
      armv7) [ "$_vbm_emach" = "2800" ] || return 1 ;;
    esac
    return 0
  fi

  if [ "$_vbm_os" = "darwin" ]; then
    case "$_vbm_magic4" in
      cffaedfe|feedfacf|cefaedfe|feedface|cafebabe|bebafeca) return 0 ;;
      *) return 1 ;;
    esac
  fi

  return 1
}

resolve_install_bin_dir() {
  if [ -n "${INSTALL_BIN_DIR:-}" ]; then
    printf '%s' "$INSTALL_BIN_DIR"
    return
  fi
  if [ "$(id -u 2>/dev/null || echo 1)" -eq 0 ] || [ -w "/usr/local/bin" ]; then
    printf '%s' "/usr/local/bin"
  else
    printf '%s' "${HOME:-/tmp}/.local/bin"
  fi
}

install_cfsmx_agent_binary() {
  detect_rust_platform || return 1

  _ica_tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/cfsmx-install-XXXXXX" 2>/dev/null || printf '%s/cfsmx-install-%s' "${TMPDIR:-/tmp}" "$$")
  mkdir -p "$_ica_tmp_dir"
  trap 'rm -rf "$_ica_tmp_dir"' EXIT INT TERM

  resolve_cfsmx_tag "${_ica_tmp_dir}/release.json" || {
    rm -rf "$_ica_tmp_dir"
    trap - EXIT INT TERM
    return 1
  }

  printf '[INFO] 目标平台: %s/%s -> %s（版本 %s）\n' "$TARGET_OS" "$TARGET_ARCH" "$ASSET_NAME" "$RESOLVED_TAG"

  _ica_gh_base=$(strip_trailing_slashes "$CFSMX_GITHUB_BASE")
  _ica_checksums_url="${_ica_gh_base}/${CFSMX_AGENT_REPO}/releases/download/${RESOLVED_TAG}/checksums.txt"
  _ica_asset_url="${_ica_gh_base}/${CFSMX_AGENT_REPO}/releases/download/${RESOLVED_TAG}/${ASSET_NAME}"

  # 第 1 步：多源拉取并解析 checksums.txt（防 HTML 伪造页）
  _ica_expected_sha=""
  _ica_cs_file="${_ica_tmp_dir}/checksums.txt"
  _ica_cs_cands=$(build_candidate_urls "$_ica_checksums_url")
  : > "${_ica_tmp_dir}/expected.sha"
  printf '%s\n' "$_ica_cs_cands" | while IFS='|' read -r _ica_direct _ica_att _ica_lbl _ica_u; do
    [ -n "$_ica_u" ] || continue
    printf '[INFO] 正在获取校验清单 checksums.txt（%s）...\n' "$_ica_lbl"
    if http_fetch_with_retry "$_ica_u" "$_ica_cs_file" "$_ica_att"; then
      _ica_sha=$(lookup_sha256_in_checksums "$_ica_cs_file" "$ASSET_NAME" || true)
      if [ -n "$_ica_sha" ]; then
        printf '%s' "$_ica_sha" > "${_ica_tmp_dir}/expected.sha"
        exit 0
      fi
      printf '[WARN] %s 返回的 checksums.txt 无效或不含 %s（可能为 HTML 错页），切换下一来源...\n' "$_ica_lbl" "$ASSET_NAME" >&2
    else
      printf '[WARN] %s 获取 checksums.txt 失败（HTTP %s），切换下一来源...\n' "$_ica_lbl" "$LAST_HTTP_CODE" >&2
    fi
  done || true
  _ica_expected_sha=$(cat "${_ica_tmp_dir}/expected.sha" 2>/dev/null || true)

  if [ -z "$_ica_expected_sha" ]; then
    printf '%s\n' "[ERROR] 所有来源均无法获取有效的 checksums.txt（请检查网络或指定 --mirror=<加速源>）" >&2
    rm -rf "$_ica_tmp_dir"
    trap - EXIT INT TERM
    return 1
  fi
  printf '[INFO] 已锁定 %s 期望 SHA-256: %s\n' "$ASSET_NAME" "$_ica_expected_sha"

  # 第 2 步：多源下载二进制 + 魔数校验 + SHA-256 双重硬校验
  _ica_bin_stage="${_ica_tmp_dir}/${ASSET_NAME}.staging"
  _ica_bin_ok="${_ica_tmp_dir}/verified.ok"
  rm -f "$_ica_bin_ok"
  _ica_bin_cands=$(build_candidate_urls "$_ica_asset_url")

  printf '%s\n' "$_ica_bin_cands" | while IFS='|' read -r _ica_direct _ica_att _ica_lbl _ica_u; do
    [ -n "$_ica_u" ] || continue
    printf '[INFO] 正在下载 %s（%s）...\n' "$ASSET_NAME" "$_ica_lbl"
    if ! http_fetch_with_retry "$_ica_u" "$_ica_bin_stage" "$_ica_att"; then
      printf '[WARN] %s 下载失败（HTTP %s），切换下一来源...\n' "$_ica_lbl" "$LAST_HTTP_CODE" >&2
      continue
    fi

    if ! validate_binary_magic "$_ica_bin_stage" "$TARGET_OS" "$TARGET_ARCH"; then
      printf '[WARN] %s 返回内容未通过 %s/%s 可执行文件魔数校验（可能为 HTML 错页或镜像劫持），丢弃并切换下一来源...\n' \
        "$_ica_lbl" "$TARGET_OS" "$TARGET_ARCH" >&2
      rm -f "$_ica_bin_stage"
      continue
    fi

    _ica_actual_sha=$(compute_file_sha256 "$_ica_bin_stage")
    if [ "$_ica_actual_sha" != "$_ica_expected_sha" ]; then
      printf '[WARN] %s SHA-256 校验失败（期望 %s，实际 %s），丢弃并切换下一来源...\n' \
        "$_ica_lbl" "$_ica_expected_sha" "$_ica_actual_sha" >&2
      rm -f "$_ica_bin_stage"
      continue
    fi

    printf '[OK] 魔数与 SHA-256 双重校验通过（来源: %s）\n' "$_ica_lbl"
    printf '1' > "$_ica_bin_ok"
    exit 0
  done || true

  if [ ! -s "$_ica_bin_ok" ] || [ ! -s "$_ica_bin_stage" ]; then
    printf '%s\n' "[ERROR] 所有下载源均未能通过二进制魔数与 SHA-256 双重校验，安装已中止。" >&2
    rm -rf "$_ica_tmp_dir"
    trap - EXIT INT TERM
    return 1
  fi

  # 第 3 步：同目录暂存 -> chmod 0755 -> 原子 rename 落盘
  INSTALLED_BIN_DIR=$(resolve_install_bin_dir)
  mkdir -p "$INSTALLED_BIN_DIR"
  INSTALLED_BIN="${INSTALLED_BIN_DIR}/cfsmx-agent"
  _ica_atomic_stage="${INSTALLED_BIN}.staging.$$"
  cp "$_ica_bin_stage" "$_ica_atomic_stage"
  chmod 0755 "$_ica_atomic_stage"
  mv -f "$_ica_atomic_stage" "$INSTALLED_BIN"

  rm -rf "$_ica_tmp_dir"
  trap - EXIT INT TERM
  printf '[OK] cfsmx-agent (%s) 已原子安装至 %s\n' "$RESOLVED_TAG" "$INSTALLED_BIN"
  return 0
}

run_cfsmx_agent_action() {
  # 在 CFSMX_SKIP_INSTALL_RUN=1 下仅执行下载、双重校验与原子落盘（供本地安全干跑测试）
  if [ "$ACTION" = "install" ]; then
    install_cfsmx_agent_binary || return 1
    if [ "${CFSMX_SKIP_INSTALL_RUN:-0}" = "1" ]; then
      printf '[OK] 已跳过服务注册（CFSMX_SKIP_INSTALL_RUN=1），可执行文件位于 %s\n' "$INSTALLED_BIN"
      return 0
    fi
    _rca_bin="$INSTALLED_BIN"
  else
    _rca_dir=$(resolve_install_bin_dir)
    if [ -x "${_rca_dir}/cfsmx-agent" ]; then
      _rca_bin="${_rca_dir}/cfsmx-agent"
    elif command -v cfsmx-agent >/dev/null 2>&1; then
      _rca_bin=$(command -v cfsmx-agent)
    else
      printf '%s\n' "[INFO] 未检测到已安装的 cfsmx-agent，回退调用旧版脚本执行 ${ACTION}"
      run_upstream_script "$@"
      return $?
    fi
  fi

  # 仅 install / update 子命令允许透传 --mirror / --channel；
  # uninstall / status / doctor 等子命令严禁透传，并过滤引导层参数（--legacy-go / --version / --install-version）
  _rca_allow_dl_flags=0
  if [ "$ACTION" = "install" ] || [ "$ACTION" = "update" ]; then
    _rca_allow_dl_flags=1
  fi

  _rca_argc=$#
  _rca_i=0
  _rca_skip_next=0
  _rca_mirror_next=0
  _rca_channel_next=0
  while [ "$_rca_i" -lt "$_rca_argc" ]; do
    _rca_a=$1
    shift
    _rca_i=$((_rca_i + 1))
    if [ "$_rca_skip_next" -eq 1 ]; then
      _rca_skip_next=0
      continue
    fi
    if [ "$_rca_mirror_next" -eq 1 ]; then
      _rca_mirror_next=0
      set -- "$@" "--mirror=${_rca_a}"
      continue
    fi
    if [ "$_rca_channel_next" -eq 1 ]; then
      _rca_channel_next=0
      set -- "$@" "--channel=${_rca_a}"
      continue
    fi
    case "$_rca_a" in
      --legacy-go|--version=*|--install-version=*)
        continue
        ;;
      --version|--install-version)
        _rca_skip_next=1
        continue
        ;;
      --install-ghproxy=*)
        if [ "$_rca_allow_dl_flags" -eq 1 ]; then
          set -- "$@" "--mirror=${_rca_a#--install-ghproxy=}"
        fi
        continue
        ;;
      --mirror=*|-mirror=*)
        if [ "$_rca_allow_dl_flags" -eq 1 ]; then
          set -- "$@" "--mirror=${_rca_a#*=}"
        fi
        continue
        ;;
      --install-ghproxy|--mirror|-mirror)
        if [ "$_rca_allow_dl_flags" -eq 1 ]; then
          _rca_mirror_next=1
        else
          _rca_skip_next=1
        fi
        continue
        ;;
      --channel=*|-channel=*)
        if [ "$_rca_allow_dl_flags" -eq 1 ]; then
          set -- "$@" "--channel=${_rca_a#*=}"
        fi
        continue
        ;;
      --channel|-channel)
        if [ "$_rca_allow_dl_flags" -eq 1 ]; then
          _rca_channel_next=1
        else
          _rca_skip_next=1
        fi
        continue
        ;;
    esac
    set -- "$@" "$_rca_a"
  done

  if [ "$ACTION" = "install" ]; then
    if [ -n "$ON_CONFLICT" ]; then
      set -- "$@" "--on-conflict=${ON_CONFLICT}"
    fi
    if [ -n "$RELEASE_CHANNEL" ]; then
      # 避免重复附加 --channel
      _rca_has_ch=0
      for _rca_chk in "$@"; do
        case "$_rca_chk" in
          --channel=*|--channel|-channel=*|-channel) _rca_has_ch=1 ;;
        esac
      done
      if [ "$_rca_has_ch" -eq 0 ]; then
        set -- "$@" "--channel=${RELEASE_CHANNEL}"
      fi
    fi
  fi

  set +e
  "$_rca_bin" "$@"
  _rca_rc=$?
  set -e
  if [ "$_rca_rc" -ne 0 ]; then
    printf '[ERROR] cfsmx-agent %s 执行失败（退出码 %d），请运行 "%s doctor" 排查连通性与权限问题。\n' \
      "$ACTION" "$_rca_rc" "$_rca_bin" >&2
  fi
  return "$_rca_rc"
}

# ---------------------------------------------------------------------------
# 执行官方旧版 Go 探针脚本（仅 --legacy-go 或测试钩子 CFSMX_UPSTREAM_SCRIPT 时触发）
# ---------------------------------------------------------------------------

run_upstream_script() {
  if [ -n "${CFSMX_UPSTREAM_SCRIPT:-}" ]; then
    if [ ! -f "$CFSMX_UPSTREAM_SCRIPT" ]; then
      printf '%s\n' "[ERROR] CFSMX_UPSTREAM_SCRIPT 不存在: $CFSMX_UPSTREAM_SCRIPT" >&2
      return 1
    fi
    sh "$CFSMX_UPSTREAM_SCRIPT" "$@"
    return $?
  fi

  _ru_url=$(build_upstream_url "install.sh")
  _ru_tmp=$(mktemp "${TMPDIR:-/tmp}/cfsmx-upstream-XXXXXX.sh" 2>/dev/null || printf '%s/cfsmx-upstream-%s.sh' "${TMPDIR:-/tmp}" "$$")
  trap 'rm -f "$_ru_tmp"' EXIT INT TERM

  if command -v curl >/dev/null 2>&1; then
    if ! curl -fsSL "$_ru_url" -o "$_ru_tmp"; then
      printf '%s\n' "[ERROR] 下载官方安装脚本失败: $_ru_url" >&2
      rm -f "$_ru_tmp"
      trap - EXIT INT TERM
      return 1
    fi
  elif command -v wget >/dev/null 2>&1; then
    if ! wget -qO "$_ru_tmp" "$_ru_url"; then
      printf '%s\n' "[ERROR] 下载官方安装脚本失败: $_ru_url" >&2
      rm -f "$_ru_tmp"
      trap - EXIT INT TERM
      return 1
    fi
  else
    printf '%s\n' "[ERROR] 未找到 curl 或 wget，无法拉取官方安装脚本" >&2
    rm -f "$_ru_tmp"
    trap - EXIT INT TERM
    return 1
  fi

  if [ ! -s "$_ru_tmp" ]; then
    printf '%s\n' "[ERROR] 官方安装脚本内容为空: $_ru_url" >&2
    rm -f "$_ru_tmp"
    trap - EXIT INT TERM
    return 1
  fi

  set +e
  sh "$_ru_tmp" "$@"
  _ru_rc=$?
  set -e
  rm -f "$_ru_tmp"
  trap - EXIT INT TERM
  return "$_ru_rc"
}

dispatch_installer() {
  if [ -n "${CFSMX_UPSTREAM_SCRIPT:-}" ] || [ "$LEGACY_GO" -eq 1 ]; then
    run_upstream_script "$@"
    return $?
  fi
  run_cfsmx_agent_action "$@"
}

print_coexist_summary() {
  _pcs_new_name=$1
  _pcs_new_url=$2

  scan_instances
  # 若上游桩脚本未实际落盘，仍确保清单包含刚安装的新实例
  if ! instance_exists "$_pcs_new_name"; then
    _pcs_norm=$(normalize_url "$_pcs_new_url")
    _pcs_entry="${_pcs_new_name}|${_pcs_new_url}|${_pcs_norm}"
    if [ -n "$FOUND_INSTANCES" ]; then
      FOUND_INSTANCES="${FOUND_INSTANCES}
${_pcs_entry}"
    else
      FOUND_INSTANCES="${_pcs_entry}"
    fi
    FOUND_COUNT=$((FOUND_COUNT + 1))
  fi

  printf '\n'
  printf '%s\n' "=================================================================="
  if [ -n "${CFSMX_UPSTREAM_SCRIPT:-}" ] || [ "$LEGACY_GO" -eq 1 ]; then
    printf '[OK] 多面板共存实例 cf-probe-%s 安装完成！\n' "$_pcs_new_name"
  else
    printf '[OK] 多面板共存实例 cfsmx-agent-%s 安装完成！\n' "$_pcs_new_name"
  fi
  printf '当前本机全部已连接面板（共 %d 个实例）：\n' "$FOUND_COUNT"
  print_instance_list "$FOUND_INSTANCES"

  if [ "$FOUND_COUNT" -ge 3 ]; then
    printf '%s\n' "[提示] 当前本机共运行 ${FOUND_COUNT} 个探针实例（约 ~12 MB 内存/实例），各自独立上报互不干扰。"
  fi

  _pcs_upstream=$(build_upstream_url "install.sh")
  _pcs_upstream_q=$(quote_single_posix "$_pcs_upstream")
  _pcs_proxy_flag=""
  if [ -n "$GH_PROXY" ]; then
    _pcs_proxy_flag=" --install-ghproxy=$(quote_single_posix "$GH_PROXY")"
  fi
  _pcs_sudo=""
  if [ "$OS_NAME" = "Darwin" ]; then
    _pcs_sudo="sudo "
  fi

  printf '\n'
  printf '%s\n' "卸载参考命令："
  if [ -n "${CFSMX_UPSTREAM_SCRIPT:-}" ] || [ "$LEGACY_GO" -eq 1 ]; then
    printf '  仅卸载本实例: curl -fsSL %s | %ssh -s -- uninstall -instance=%s%s\n' "$_pcs_upstream_q" "$_pcs_sudo" "$_pcs_new_name" "$_pcs_proxy_flag"
    printf '  卸载全部实例: curl -fsSL %s | %ssh -s -- uninstall --all%s\n' "$_pcs_upstream_q" "$_pcs_sudo" "$_pcs_proxy_flag"
  else
    printf '  仅卸载本实例: cfsmx-agent uninstall --instance=%s\n' "$_pcs_new_name"
    printf '  状态与诊断  : cfsmx-agent doctor --instance=%s\n' "$_pcs_new_name"
  fi
  printf '%s\n' "=================================================================="
}

# ---------------------------------------------------------------------------
# 参数解析与无损过滤（剥离 --on-conflict，完整保留其余全部参数）
# ---------------------------------------------------------------------------

_argc=$#
_idx=0
_expect_value=""

while [ "$_idx" -lt "$_argc" ]; do
  _arg=$1
  shift
  _idx=$((_idx + 1))

  if [ -n "$_expect_value" ]; then
    case "$_expect_value" in
      on_conflict)
        ON_CONFLICT="$_arg"
        _expect_value=""
        continue
        ;;
      instance)
        EXPLICIT_INSTANCE="$_arg"
        ;;
      url)
        TARGET_URL="$_arg"
        ;;
      ghproxy)
        GH_PROXY="$_arg"
        ;;
      channel)
        RELEASE_CHANNEL="$_arg"
        CHANNEL_EXPLICIT=1
        ;;
      version)
        TARGET_VERSION="$_arg"
        ;;
    esac
    _expect_value=""
    set -- "$@" "$_arg"
    continue
  fi

  case "$_arg" in
    --legacy-go)
      LEGACY_GO=1
      continue
      ;;
    --on-conflict=*)
      ON_CONFLICT=${_arg#--on-conflict=}
      continue
      ;;
    --on-conflict)
      _expect_value="on_conflict"
      continue
      ;;
    -instance=*)
      EXPLICIT_INSTANCE=${_arg#-instance=}
      ;;
    --instance=*)
      EXPLICIT_INSTANCE=${_arg#--instance=}
      ;;
    -instance|--instance)
      _expect_value="instance"
      ;;
    --report-url=*)
      TARGET_URL=${_arg#--report-url=}
      _arg="-url=$TARGET_URL"
      ;;
    -url=*)
      TARGET_URL=${_arg#-url=}
      ;;
    --url=*)
      TARGET_URL=${_arg#--url=}
      ;;
    -url|--url)
      _expect_value="url"
      ;;
    --install-ghproxy=*)
      GH_PROXY=${_arg#--install-ghproxy=}
      ;;
    --install-ghproxy)
      _expect_value="ghproxy"
      ;;
    --mirror=*)
      GH_PROXY=${_arg#--mirror=}
      ;;
    --mirror)
      _expect_value="ghproxy"
      ;;
    --channel=*)
      RELEASE_CHANNEL=${_arg#--channel=}
      CHANNEL_EXPLICIT=1
      ;;
    --channel)
      _expect_value="channel"
      ;;
    --version=*)
      TARGET_VERSION=${_arg#--version=}
      ;;
    --version)
      _expect_value="version"
      ;;
    --install-version=*)
      TARGET_VERSION=${_arg#--install-version=}
      ;;
    --install-version)
      _expect_value="version"
      ;;
    -*)
      ;;
    *)
      if [ -z "$ACTION" ]; then
        ACTION="$_arg"
      fi
      ;;
  esac

  set -- "$@" "$_arg"
done

# -url / --report-url accept the entire endpoint, including a case-sensitive path.
# 优先读取 CFSMX_REPORT_URL，回退兼容旧变量 CFSM_REPORT_URL。
if [ "$ACTION" = install ] && [ -z "$TARGET_URL" ]; then
  if [ -n "${CFSMX_REPORT_URL:-}" ]; then
    TARGET_URL=$CFSMX_REPORT_URL
    set -- "$@" "-url=$TARGET_URL"
  elif [ -n "${CFSM_REPORT_URL:-}" ]; then
    TARGET_URL=$CFSM_REPORT_URL
    set -- "$@" "-url=$TARGET_URL"
  fi
fi

if [ -n "$ON_CONFLICT" ]; then
  case "$ON_CONFLICT" in
    overwrite|coexist|abort) ;;
    *)
      printf '%s\n' "[ERROR] 无效的 --on-conflict 参数值: $ON_CONFLICT（仅支持 overwrite|coexist|abort）" >&2
      exit 1
      ;;
  esac
fi

if [ -n "$RELEASE_CHANNEL" ]; then
  case "$RELEASE_CHANNEL" in
    stable|beta) ;;
    *)
      printf '%s\n' "[ERROR] 无效的 --channel 参数值: $RELEASE_CHANNEL（仅支持 stable|beta）" >&2
      exit 1
      ;;
  esac
fi

if [ -n "$GH_PROXY" ]; then
  if ! is_valid_mirror_url "$GH_PROXY"; then
    printf '%s\n' "[ERROR] 无效的 --mirror / --install-ghproxy 参数值: 仅支持不含空白、换行或 '|' 的 http(s):// URL" >&2
    exit 1
  fi
fi

# 非 install 或已显式指定 -instance= 时，零干预直接执行
if [ "$ACTION" != "install" ] || [ -n "$EXPLICIT_INSTANCE" ]; then
  dispatch_installer "$@"
  exit $?
fi

# ---------------------------------------------------------------------------
# 通用 N 面板全量探测状态机
# ---------------------------------------------------------------------------

resolve_config_scope
check_cross_scope_hint
scan_instances

# 分支 A：本机 0 个已装实例，静默直通安装默认实例
if [ "$FOUND_COUNT" -eq 0 ]; then
  dispatch_installer "$@"
  exit $?
fi

TARGET_URL_NORM=$(normalize_url "$TARGET_URL")
MATCHED_INST=$(find_matching_instance_by_url "$TARGET_URL_NORM")

# 分支 B：目标面板 URL 已命中现有实例（默认或第 K 个命名实例），原地更新
if [ -n "$MATCHED_INST" ]; then
  if [ "$MATCHED_INST" = "__DEFAULT__" ]; then
    printf '%s\n' "[INFO] 检测到目标面板已连接到实例 cf-probe，正在原地更新配置（其余面板不受影响）"
    dispatch_installer "$@"
    exit $?
  else
    printf '%s\n' "[INFO] 检测到目标面板已连接到实例 cf-probe-${MATCHED_INST}，正在原地更新配置（其余面板不受影响）"
    set -- "$@" "-instance=${MATCHED_INST}"
    dispatch_installer "$@"
    exit $?
  fi
fi

# 分支 C：目标面板不在已有列表中，且本机已连 K >= 1 个其他面板
SUGGESTED_NAME=$(suggest_unique_instance_name "$TARGET_URL")
COEXIST_NAME=""

printf '\n'
printf '[INFO] 检测到本机已连接 %d 个其他面板实例：\n' "$FOUND_COUNT"
print_instance_list "$FOUND_INSTANCES"
printf '本次目标面板 URL: %s\n' "${TARGET_URL:-"(未指定)"}"

if [ "$ON_CONFLICT" = "overwrite" ]; then
  printf '%s\n' "[INFO] 按 --on-conflict=overwrite 覆盖默认实例 (cf-probe)，其余已共存实例保持不变"
elif [ "$ON_CONFLICT" = "coexist" ]; then
  COEXIST_NAME="$SUGGESTED_NAME"
  printf '%s\n' "[INFO] 按 --on-conflict=coexist 并行新增独立实例 cf-probe-${COEXIST_NAME}"
elif [ "$ON_CONFLICT" = "abort" ]; then
  printf '%s\n' "[INFO] 检测到已有其他面板连接，按 --on-conflict=abort 已取消安装"
  exit 0
else
  # 判断是否存在可用交互终端（支持测试钩子 CFSMX_TTY_INPUT 与 CFSMX_NON_INTERACTIVE）
  _interactive=0
  _tty_in="/dev/tty"
  _tty_out="/dev/tty"

  if [ "${CFSMX_NON_INTERACTIVE:-0}" = "1" ]; then
    _interactive=0
  elif [ -n "${CFSMX_TTY_INPUT:-}" ] && [ -r "$CFSMX_TTY_INPUT" ]; then
    _interactive=1
    _tty_in="$CFSMX_TTY_INPUT"
    _tty_out=""
  elif [ -r /dev/tty ] && [ -w /dev/tty ] && ( exec </dev/tty >/dev/tty ) 2>/dev/null; then
    _interactive=1
    _tty_in="/dev/tty"
    _tty_out="/dev/tty"
  fi

  if [ "$_interactive" -eq 1 ]; then
    exec 3<"$_tty_in"
    _prompt_out() {
      if [ -n "$_tty_out" ]; then
        printf '%s' "$1" >"$_tty_out"
      else
        printf '%s' "$1" >&2
      fi
    }

    _prompt_out "
请选择安装方式：
  [1] 覆盖默认实例 (cf-probe)（默认）—— 替换默认面板，其余已共存实例保持不变
  [2] 并行新增一个面板连接（多面板共存）—— 保留全部现有 ${FOUND_COUNT} 个面板，以独立实例 cf-probe-${SUGGESTED_NAME} 并行上报
  [0] 取消安装
"
    while :; do
      _prompt_out "请输入选项 [1/2/0]（直接回车默认 1）: "
      if ! IFS= read -r _choice <&3; then
        _choice="1"
      fi
      _choice=$(printf '%s' "$_choice" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
      case "$_choice" in
        ""|1)
          printf '%s\n' "[INFO] 已选择 [1] 覆盖默认实例 (cf-probe)"
          break
          ;;
        0)
          exec 3<&-
          printf '%s\n' "[INFO] 已取消安装，现有面板未受影响"
          exit 0
          ;;
        2)
          while :; do
            _prompt_out "请输入新实例短名（直接回车使用 ${SUGGESTED_NAME}，仅限小写字母/数字/_/-，最长 32 位）: "
            if ! IFS= read -r _custom_name <&3; then
              _custom_name=""
            fi
            _custom_name=$(printf '%s' "$_custom_name" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
            if [ -z "$_custom_name" ]; then
              COEXIST_NAME="$SUGGESTED_NAME"
              break
            fi
            if ! is_valid_instance_name "$_custom_name"; then
              _prompt_out "[WARN] 实例名不合法：必须以小写字母或数字开头，仅允许小写字母、数字、_、-，且不超过 32 位，请重试。
"
              continue
            fi
            if instance_exists "$_custom_name"; then
              _prompt_out "[WARN] 实例 cf-probe-${_custom_name} 已存在，请换一个名称。
"
              continue
            fi
            COEXIST_NAME="$_custom_name"
            break
          done
          printf '%s\n' "[INFO] 已选择 [2] 多面板共存，将创建独立实例 cf-probe-${COEXIST_NAME}"
          break
          ;;
        *)
          _prompt_out "[WARN] 无效选项 \"${_choice}\"，请输入 1、2 或 0。
"
          ;;
      esac
    done
    exec 3<&-
  else
    printf '%s\n' "[WARN] 当前无交互终端，将执行默认操作 [1] 覆盖默认实例 (cf-probe)。如需无交互多面板共存，请追加 --on-conflict=coexist 或 -instance=<名称>。"
  fi
fi

if [ -n "$COEXIST_NAME" ]; then
  set -- "$@" "-instance=${COEXIST_NAME}"
fi

if dispatch_installer "$@"; then
  if [ -n "$COEXIST_NAME" ]; then
    print_coexist_summary "$COEXIST_NAME" "$TARGET_URL"
  fi
  exit 0
else
  exit $?
fi
