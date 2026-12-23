import { zh, en } from './i18n.js'
import { adminTabs, settingsSections } from './navigation.js'

// 只记录导航目的地。搜索结果不能直接执行写操作。
const catalog = []
function add(tab, section, entries) {
  const group = settingsSections[section] || adminTabs[tab]
  for (const [id, label, keywords = '', badgeType = 'input'] of entries) {
    catalog.push({
      id, tab, section, badgeType,
      titleZh: zh[label] || label, titleEn: en[label] || label,
      groupZh: zh[group], groupEn: en[group],
      pathZh: section ? zh.navSettings + ' / ' + zh[group] : zh[group],
      pathEn: section ? en.navSettings + ' / ' + en[group] : en[group],
      keywords: id + ' ' + keywords
    })
  }
}

for (const [tab, label] of Object.entries(adminTabs)) {
  const aliases = {
    servers: '节点 域名 批量 排序 node batch sort',
    settings: 'settings preferences 配置',
    account: '登录 账户 account sign in credentials',
    apiMcp: 'oauth api tokens audit log openapi 令牌 审计',
    database: 'backup export import history 备份 导入 导出 清空历史',
    themeStore: 'theme store preview 预览 后台主题'
  }
  add(tab, '', [['nav_' + tab, label, aliases[tab], 'page']])
}
for (const [section, label] of Object.entries(settingsSections)) {
  add('settings', section, [['nav_' + section, label, section, 'page']])
}
add('settings', 'display', [
  ['display_basic', 'displayBasic', '站点 标题 时区 title timezone'],
  ['display_modes', 'settingsDefaultTheme', 'table card theme light dark language 语言 主题 卡片 表格'],
  ['display_switches', 'settingsShowPrice', 'price expire traffic three net 价格 到期 流量 三网'],
  ['display_wss', 'displayAdvanced', 'websocket wss timeout 超时'],
  ['favicon', 'settingsFavicon', '图标 favicon'],
  ['display_assets', 'displayAssets', 'background custom head css script 背景 白名单 脚本'],
  ['theme_options', 'visitorDefaults', 'json 主题参数 default map icp 视图 地图 备案 公告'],
  ['csp_frame_ancestors', 'settingsCspFrameAncestors', 'iframe embed frame-ancestors csp 嵌入 白名单']
])
add('settings', 'notifications', [
  ['notif_channels', 'notifStep1Title', 'telegram tg bot token chat id smtp webhook headers body json onebot gotify serverchan wxpusher bark feishu dingtalk wecom 飞书 钉钉 企业微信 邮件 渠道 回调 请求头 测试通知 test'],
  ['alert_policy', 'notifStep2Title', 'rules 策略 规则'],
  ['notif_rules', 'settingsTrafficThreshold', 'offline delay expire reminder 离线 到期 时间 提醒 流量 阈值'],
  ['notif_lang_template', 'messageFormat', 'language template 语言 模板'],
  ['resource_alert_rules', 'resourceTitle', 'cpu ram disk tcp udp 内存 磁盘 带宽 连接']
])
add('settings', 'cloudflare', [
  ['admin_side', 'adminDetailSide', '管理侧 admin WAF Access Turnstile'],
  ['static_visitor_r2_bucket', 'svBucket', 'R2 桶名 bucket name'],
  ['cf_access_scope','Access · Scope','保护范围 whole host admin_path'],
  ['cf_access_emails','Access · Email','允许管理员邮箱'],
  ['cf_access_team_domain','Access · Team','团队域'],
  ['cf_access_skip_password','Access · SSO','免密 skip password'],
  ['cf_waf_rate_limit_enabled','Rate Limiting','每 IP 10 秒限流'],
  ['agent_ws_require_handshake_auth','Agent WebSocket','握手认证'],
  ['agent_report_host_only','Agent · Host only','上报专用域独占'],
  ['agent_allow_legacy_update','Agent · /update','旧上报路径 迁移'],
  ['cf_access_enabled','Zero Trust · Cloudflare Access','管理 邮箱 范围 免密 team domain'],
  ['admin_waf_enabled','Admin WAF','管理侧 Edge 限流'],
  ['visitor_host_mode','Visitor Host','游客 跟随 独立 SSR R2'],
  ['visitor_waf_enabled','Visitor WAF','游客侧 SSR 防护'],
  ['visitor_turnstile','Visitor Turnstile','游客 3 秒盾'],
  ['agent_host_mode','Agent Host','探针 上报 独立 跟随'],
  ['agent_waf_enabled','Agent WAF','上报 UA Path'],
  ['waf_backups','WAF · JSON','历史 规则备份 恢复 restore backup'],
  ['cf_token_template', 'cfUnifiedCredTitle', '凭证 创建 模板 权限 template cfsmx cfsm'],
  ['manual_account', 'manualAccount', '选择 Cloudflare 账户 账号 Account ID'],
  ['cloudflare_token', 'Cloudflare API Token', '主令牌 凭据'],
  ['cf_integrations', 'integrations', '托管能力 集成能力 managed services integrations zone'],
  ['cf_wizard', 'cfCreateTokenBtn', 'token template 预填 生成 权限 向导'],
  ['cf_health', 'healthDetails', '权限体检明细 permission details'],
  ['cf_token_check', 'verifySave', '重新校验权限 权限体检 permission check tokens', 'action'],
  ['cf_quota_test', 'cfVerifyQuotaTitle', 'd1 workers durable objects quota 实查 预估 R2 免费额度 额度实查 配额 用量 测试 连接 dns test'],
  ['cf_dns_enabled', 'cfDdnsGlobalTitle', 'dns ddns 全局 自动更新 开关', 'switch'],
  ['cf_dns_notify', 'cfDdnsNotifyGlobal', 'ddns notifications 变动 通知', 'switch'],
  ['sec_turnstile', 'secTurnstileSectionTitle', 'captcha site key secret key scope managed 一键配置 自动配置 校验 验证码 防护 范围', 'switch'],
  ['cf_visitor_route', 'visitorRoute', '游客专用域 DNS workers route'],
  ['cf_static', 'svStatic', 'R2 静态 游客域 推流 快照 分片 static visitor snapshot history'],
  ['sec_edge', 'edgeTitle', 'rate limit 10s 限流 预览 规则 diff 撤销 AI 合并 汇总 同步'],
  ['cf_waf_panel_hosts', 'protectedHosts', 'waf host 面板域名'],
  ['cf_ingest_route', 'routeTitle', 'dns workers route 脚本名 独立 隐藏 零 CT 建路'],
  ['waf_manual', 'manualWaf', '表达式 expression'],
])
add('settings', 'cloudflare', [
  ['visitor_only_hosts', 'visitorHosts', '游客专用域 独立 域名 访客 visitor only public host 404'],
  ['auto_discovery', 'discoveryTitle', '自动接入 自动发现 auto discovery', 'switch'],
  ['sec_surge', 'surgeTitle', 'surge shield auto 静态 熔断 强制 解除'],
  ['surge_thresholds', 'thresholds', 'surge shield cooldown snapshot ttl req ws 并发 建连 冷却 周期'],
  ['sec_report', 'reportTitle', 'agent ws 握手 鉴权 过渡 旧入口 /update'],
  ['agent_report_host', 'reportHost', '隐藏域 私有 域名 host only'],
  ['agent_report_path', 'reportPath', '高熵 随机 路径 path'],
  ['ua', 'secCustomUa', 'user agent'],
  ['report_guide', 'migrationTitle', 'guide 迁移 指引']
])
add('account', '', [
  ['sec_credentials', 'secAdminUserTitle', 'login admin 登录 管理员'],
  ['username', 'adminUsername', 'username login admin 用户名 登录 管理员'],
  ['password', 'secChangePasswordBtn', 'change password 确认密码'],
  ['sec_passkey', 'secPasskeyTitle', 'webauthn touch id face id 通行密钥 生物识别'],
  ['sec_advanced', 'secAdvancedTitle', 'public private is_public 公开 访客 私有'],
  ['jwt_secret', 'forceLogout', '签名 session 会话']
])
add('settings', 'ping', [['ping_nodes', 'pingNodesTitle', 'ct cu cm bgp node 电信 联通 移动 测速 延迟 节点']])

add('database', '', [
  ['db_backup', 'dbBackupTitle', '备份 导入 导出 backup export import'],
  ['db_maintenance', 'dbMaintenanceTitle', '维护 历史 history maintenance'],
  ['archive', 'archiveTitle', '归档 archive D1']
])
add('apiMcp', '', [
  ['api_quick', 'apiMcpQuickTitle', '快速接入 quick start'],
  ['api_tokens', 'apiMcpTokensTitle', '已授权令牌 authorized tokens'],
  ['api_issue', 'apiMcpIssueTitle', '签发新令牌 issue token'],
  ['api_audit', 'apiMcpAuditTitle', '审计日志 audit logs']
])
add('themeStore', '', [
  ['visitor_theme', 'themeVisitorTitle', '访客监控页主题 visitor theme follow'],
  ['advanced_admin_theme', 'advancedTheme', '管理主题 admin theme']
])
add('servers', '', [
  ['server_ddns', 'adminDetailDdnsTitle', '节点 Cloudflare DDNS server'],
  ['server_config', 'adminDetailConfigTitle', '节点配置与上报诊断 agent reporting diagnostics']
])

export const settingsCatalog = catalog
