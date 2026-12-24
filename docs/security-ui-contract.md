[← 返回首页 README](../README.md) · [English](../README_EN.md)

# CFSMX 安全设置与主题接口

后续章节覆盖早期约定，当前路由与权限以文末契约为准。面板示例域名为 `panel.example.com`，独立上报域为 `ingest.example.com`。示例中的域名、路径和时间均为测试数据。

## 设置读写

内置和外置后台都向当前站点 `POST /admin/api`，使用管理员会话和 JSON 请求体。用 `{"action":"get_settings"}` 读取 `settings`，用下面的方式只提交变化字段。REST 客户端可用 `PATCH /api/v1/settings` 提交同样的 `settings` 对象或直接提交其内容。保留未传的键，清空字符串须显式传 `""`。切换站点时丢弃旧表单、异步返回结果、预览和复制状态。

```json
{"action":"save_settings","settings":{"cf_waf_rate_limit_10s":"80","surge_shield_mode":"auto"}}
```

开关接受布尔值或字符串 `"true"` / `"false"`。整数接受 JSON 整数或纯十进制数字字符串。下表默认值均为字符串。非法输入返回 HTTP 400。所有字段保存在 D1 的 `settings.site_options` JSON 内。

| 键 | 默认值 | 约束与行为 |
| --- | --- | --- |
| `agent_report_host` | `""` | 可带 http(s) 前缀、端口 0–65535 和尾斜杠，存为小写纯主机名。至少两段，总长不超过 253，标签 1–63 位 ASCII 字母数字和内部连字符，末段含字母。禁止当前管理面板域 |
| `agent_report_path` | `""` | 归一为单个前导斜杠后总长 8–128，区分大小写，只允许 ASCII 字母数字、下划线、连字符和斜杠。留空表示 /update |
| `agent_report_host_only` | `false` | 配置独立域后仅接受独立域上报 |
| `agent_report_host_block_web` | `true` | Worker 在独立域对非上报请求返回空 404。Edge 同步后始终在独立域拒绝非上报路径，包括静态资源 |
| `agent_allow_legacy_update` | `true` | 配置动态路径时迁移期保留 /update。动态路径为空时 /update 始终为上报入口 |
| `agent_ws_require_handshake_auth` | `false` | 开启时探针 WS 升级要带 X-CFSM-Secret 或 Bearer 上报密钥。关闭时允许在首帧验证，显式错误的握手凭据仍拒绝 |
| `cf_waf_token` | `""` | 去两端空白，最多 256 位可见 ASCII，禁止内部空白和掩码占位值 |
| `cf_waf_reuse_cf_token` | `true` | 仅在独立令牌为空时复用 cloudflare_token |
| `cf_waf_zone_id` | `""` | 1–64 位 ASCII 字母数字、下划线或连字符。空值依次使用 cf_dns_zone_id、首个面板域名逐级查询所属 Zone |
| `cf_waf_panel_hosts` | `""` | 逗号分隔纯域名，去空白、末尾点、小写去重，末段以字母开头。禁止通配符、端口、URL、空分段。空值使用管理请求的 hostname。所有受保护域必须属于同一个 Zone，上报域不能出现在面板列表中 |
| `cf_waf_rate_limit_enabled` | `true` | 管理一条限流规则，关闭后下次同步删除己方限流规则。存在其他限流规则时跳过整个限流阶段 |
| `cf_waf_rate_limit_10s` | `60` | 10–300，每 IP 每 10 秒 |
| `surge_shield_mode` | `auto` | auto 自动，always_static 游客始终静态，off 关闭自动保护 |
| `surge_shield_req_10s` | `120` | 20–5000，单实例游客动态 GET 请求 |
| `surge_shield_ws_concurrent` | `30` | 5–500，全局游客 WS 并发。原有连接配额仍然有效 |
| `surge_shield_ws_connect_10s` | `25` | 5–500，全局游客 10 秒建连 |
| `surge_shield_cooldown_sec` | `300` | 30–3600，自动冷却秒数 |
| `surge_shield_snapshot_ttl_sec` | `45` | 10–300，冻结和轮询秒数 |

上报路径禁止任意 `/install` 前缀，以及以下首段及子路径，忽略大小写。`admin`、`api`、`assets`、`static`、`files`、`mikus`、`flags`、`os-icons`、`oauth`、`mcp`、`.well-known`、`cdn-cgi`、`theme`、`__do`、`favicon.ico`、`updateDatabase`、`clearHistory`。使用 `src/shared/agentReport.js` 和 `src/shared/securitySettings.js` 对齐表单校验。安装脚本始终从面板下载，上报地址单独拼接。建议先迁移探针，再封口并重新预览同步。

### 敏感字段

- 管理员 `get_settings` 仅对非密钥字段返回实际值。凭据按[第 5.2 节](#secret-read-contract)首尾掩码，短值全遮盖。REST 和 MCP 默认隐藏上报域名、路径和 Access 邮箱，用对应的 `*_configured` 表示是否已设置。仅 `full` 可显式指定 `include_secrets=true` 按需读取允许揭示的字段。
- 六项上报配置以及全部 Cloudflare API 令牌（`cloudflare_token`、`cf_dns_token`、`cf_waf_token`）均排除在便携 JSON 导入导出之外（D1 原生备份仍保留，`cloudflare_account_id` 非密钥可随迁移导出）。`cf_dns_reuse_cf_token` 与 `cf_waf_reuse_cf_token` 默认均为 `"true"`，仅在明确配置独立子令牌或显式关闭复用时才不回退主 `cloudflare_token`。公开配置、HTML 和 OpenAPI 不包含真实凭据。预览表达式及 Diff 可能包含隐藏域、路径和 UA，只能在授权页面显示，勿写入控制台、埋点或浏览器持久缓存。
- 保存仅改变本地配置和护盾策略。改变域名、UA、迁移开关、路径、限流值后重新预览和显式同步。清空 Token 前先撤销不再使用的规则。已有连接的身份在握手时确定。

## 管理动作

下面每组先列请求体，再列完整响应体。所有动作都使用 `POST /admin/api`，要求管理员会话或 full 权限的 API 凭据。匿名 HTTP 401，read 权限 HTTP 403，均返回 `{"error":"full_scope_required"}`。App 口令仅适用于只读仪表盘。业务错误通过 HTTP 200 的 `success:false`、`error`、`message` 表达。四个边缘动作和手动覆盖记录到 `api_audit_logs`，审计不保存原始规则或令牌。

### 令牌权限体检 cf_token_check

十二项体检仅向 Cloudflare 发起只读请求。管理员会话或 `full` 凭据可调用 `POST /admin/api` 的 `cf_token_check`，REST 对应 `POST /api/v1/cloudflare/token-check`。默认不写配置和审计。显式传布尔 `persist:true` 且未演练时，可保存有效凭据草稿和体检结果并记录审计。

所有请求字段均可选，支持检测**未保存表单草稿**，未传的键自动回退 D1 最新保存的设置：

- `cloudflare_token`：传入掩码 `"***configured***"` 或省略该键时自动回退 D1 已保存的 `cloudflare_token`；显式传入 `""` 视为清空未配置（返回 `tokenConfigured: false`，12 项能力均标 `missing_token`）；含非法空白或控制字符时返回 `{"success":false,"error":"invalid_token","message":"..."}`。
- `cloudflare_account_id`：须为 32 位十六进制字符；缺失或格式无效时 `accountIdConfigured: false`，`analytics` 与 `turnstile` 标 `missing_account_id`。
- `cf_dns_zone_id`（亦兼容 `cf_waf_zone_id`）指定时查询单个 Zone。未指定时按面板主机逐级精确查询活跃 Zone，无匹配时不借用其他 Zone 探测。
- `cf_waf_panel_hosts`：逗号分隔面板域名，辅助在未填 `cf_dns_zone_id` 时精准匹配所属 Zone。

```json
{
  "action": "cf_token_check",
  "cloudflare_token": "***configured***",
  "cloudflare_account_id": "0123456789abcdef0123456789abcdef",
  "cf_dns_zone_id": "",
  "cf_waf_panel_hosts": "panel.example.com"
}
```

<details><summary>完整响应</summary>

```json
{
  "success": true,
  "checkedAt": 1800000000000,
  "tokenConfigured": true,
  "tokenKind": "user",
  "accountIdConfigured": true,
  "targetZone": {
    "id": "zone_demo",
    "name": "example.com"
  },
  "zones": [
    {
      "id": "zone_demo",
      "name": "example.com"
    }
  ],
  "capabilities": {
    "zones": {
      "status": "ok",
      "ok": true,
      "requiredKey": "zone:read",
      "message": ""
    },
    "analytics": {
      "status": "ok",
      "ok": true,
      "requiredKey": "account_analytics:read",
      "message": ""
    },
    "dns": {
      "status": "ok",
      "ok": true,
      "requiredKey": "dns:edit",
      "writeVerified": false,
      "writeNote": true,
      "message": "已实测读权限；写入权限在首次同步时由 Cloudflare 校验"
    },
    "turnstile": {
      "status": "denied",
      "ok": false,
      "requiredKey": "challenge_widgets:edit",
      "message": "缺少 Account Turnstile 权限（Account → Turnstile → Edit）"
    },
    "waf": {
      "status": "denied",
      "ok": false,
      "requiredKey": "zone_waf:edit",
      "preservedCustomCount": 0,
      "rateLimitOccupiedByOther": false,
      "message": "缺少 Zone WAF 权限（zone_waf:edit）"
    },
    "workers_routes": {
      "status": "denied",
      "ok": false,
      "requiredKey": "workers_routes:edit",
      "message": "缺少 Zone Workers Routes 权限（workers_routes:edit）"
    },
    "workersScripts": { "status": "ok", "ok": true, "optional": true, "requiredKey": "workers_scripts:edit" },
    "access": { "status": "ok", "ok": true, "optional": true, "requiredKey": "access:edit" },
    "accessOrg": { "status": "ok", "ok": true, "optional": true, "requiredKey": "access_acct:read" },
    "r2": { "status": "ok", "ok": true, "optional": true, "requiredKey": "workers_r2:edit"
    },
    "cache_rules": { "status": "ok", "ok": true, "optional": true, "requiredKey": "cache_settings:edit" },
    "transform_rules": { "status": "ok", "ok": true, "optional": true, "requiredKey": "zone_transform_rules:edit" }
  },
  "allTwelvePassed": false,
  "missingKeys": [
    "challenge_widgets:edit",
    "zone_waf:edit",
    "workers_routes:edit"
  ]
}
```

</details>

即使部分或全部能力返回 `denied` / `missing_account_id` / `blocked_by_zone` / `invalid_zone` / `missing_token`，顶层 `success` 仍为 `true`，便于前端一次性渲染 12 张状态卡和 `missingKeys` 清单。顶层 `tokenKind`（`'account' | 'user' | 'unknown'`）为只读提示字段：以 `cfat_` 开头识别为 `'account'`（Cloudflare 官方账号级 Token 暂不支持 Turnstile API），以 `cfut_` 开头或探测通过的非 `cfat_` 令牌识别为 `'user'`，未配置或无法判别时为 `'unknown'`。仅参数非法（如 `invalid_token`）时顶层 `success` 为 `false`。

#### 基础六项能力状态枚举与附加字段

| 能力键 | 只读探测端点 | 状态枚举 `status` | 附加字段与判定规则 |
| --- | --- | --- | --- |
| `zones` | `GET /zones/{zoneId}` 或 `GET /zones?status=active&per_page=50` | `ok` / `denied` / `invalid_zone` / `missing_token` / `error` | 404 判 `invalid_zone`；401/403（code 10000/9109）或活跃 Zone 列表为空判 `denied` |
| `analytics` | GraphQL `d1AnalyticsAdaptiveGroups(limit: 1)`（当日 1 天） | `ok` / `denied` / `missing_account_id` / `missing_token` / `error` | 依赖 32 位 hex `cloudflare_account_id`；空数组视为有权限（`ok`） |
| `dns` | `GET /zones/{targetZoneId}/dns_records?per_page=1` | `ok` / `denied` / `blocked_by_zone` / `missing_token` / `error` | 固定附带 `writeVerified: false` 与 `writeNote: true`；无 `zoneId` 时只要定位到 `targetZone` 仍实测 DNS 读权限 |
| `turnstile` | `GET /accounts/{accountId}/challenges/widgets?per_page=5` | `ok` / `denied` / `missing_account_id` / `missing_token` / `error` | 遵循 Cloudflare OpenAPI `per_page >= 5` 约束，仅只读列表，绝不创建 Widget；检测到 `cfat_` 账号级 Token 被拒绝时返回 `status: "denied"`、`unsupportedByAccountToken: true` 并引导改用用户级 Token；非权限 HTTP 400 保留 `httpStatus` 与上游错误细节 |
| `waf` | 并行 `GET .../rulesets/phases/{http_request_firewall_custom,http_ratelimit}/entrypoint` | `ok` / `denied` / `blocked_by_zone` / `missing_token` / `error` | 404（code 10003）视为有权限且规则集为空（`ok`）；返回非 `cfsmx_` 规则摘要 `preservedCustomCount`（数字）与 `rateLimitOccupiedByOther`（布尔） |
| `workers_routes` | `GET /zones/{targetZoneId}/workers/routes` | `ok` / `denied` / `blocked_by_zone` / `missing_token` / `error` | 依赖 `targetZone` 定位，用于隐藏上报域零 CT 自动建路前置检查 |

#### `missingKeys` 与 Cloudflare 官方 `permissionGroupKeys` 映射

`missingKeys` 按固定顺序收集所有 `status === "denied"` 项的 `requiredKey`。前端向导仅生成**用户级 API Token** 模板链接（[创建用户令牌](https://dash.cloudflare.com/profile/api-tokens)；因 Cloudflare 账号级 Token `cfat_` 官方不支持 Turnstile），按 `:` 拆分为 `{ key, type }`。12 项权限键（含 `challenge_widgets:edit` 与 `zone_waf:edit`）均已通过真实 Cloudflare 控制台验证，可在摘要页 12/12 自动预填；前端保留默认折叠的三栏手动对照表作为备用参考：

| 能力键 | `requiredKey` | `permissionGroupKeys` 项 | Cloudflare 控制台权限项 | 对应功能 |
| --- | --- | --- | --- | --- |
| `zones` | `zone:read` | `{"key":"zone","type":"read"}` | Zone → Zone → Read | Token 有效性、Zone 列表与目标 Zone 定位 |
| `analytics` | `account_analytics:read` | `{"key":"account_analytics","type":"read"}` | Account → Account Analytics → Read | Cloudflare 免费额度统计（D1 / Workers / DO） |
| `dns` | `dns:edit` | `{"key":"dns","type":"edit"}` | Zone → DNS → Edit | DDNS 自动/手动同步与隐藏上报域 DNS 建路 |
| `turnstile` | `challenge_widgets:edit` | `{"key":"challenge_widgets","type":"edit"}` | Account → Turnstile Sites (Turnstile) → Edit | Turnstile Widget 一键自动配置（仅用户级 Token 支持） |
| `waf` | `zone_waf:edit` | `{"key":"zone_waf","type":"edit"}` | Zone → Zone WAF → Edit | Edge WAF 自定义规则与 10s 限流同步 |
| `workers_routes` | `workers_routes:edit` | `{"key":"workers_routes","type":"edit"}` | Zone → Workers Routes → Edit | 隐藏上报域零 CT Workers Route 自动建路 |
| workersScripts | workers_scripts:edit | {"key":"workers_scripts","type":"edit"} | Account → Workers Scripts → Edit | 自定义域名 |
| access | access:edit | {"key":"access","type":"edit"} | Account → Access Apps and Policies → Edit | 应用和邮箱策略 |
| accessOrg | access_acct:read | {"key":"access_acct","type":"read"} | Account → Access Organizations, Identity Providers and Groups → Read | 团队域名自动识别，可手填 |
| r2 | workers_r2:edit | {"key":"workers_r2","type":"edit"} | Account → Workers R2 Storage → Edit | 静态快照 |
| cache_rules | cache_settings:edit | {"key":"cache_settings","type":"edit"} | Zone → Cache Rules → Edit | 边缘缓存 |
| transform_rules | zone_transform_rules:edit | {"key":"zone_transform_rules","type":"edit"} | Zone → Transform Rules → Edit | 路径重写 |

### 预览 cf_waf_preview

只对 Cloudflare 发起 GET。先确认 Zone Read，再分别读取自定义防火墙和限流阶段，404 按空规则集处理。预检布尔值表示读取成功，false 包含未尝试。只读请求不能证明写权限，因此 `preflight.write` 始终为 `unverified`。展示 `custom` / `rate` 的保留摘要、`diff.before` 与 `diff.after`。按 `ref` 对比，逐条复制 `rules.custom[]` / `rules.rate[]` 的 `expression` 原文。规则表达式上限 4096 字符。

```json
{
  "action": "cf_waf_preview"
}
```

<details><summary>完整响应</summary>


```json
{
  "success": true,
  "warnings": [],
  "written": [],
  "preflight": {
    "zone": true,
    "custom": true,
    "rate": true,
    "write": "unverified"
  },
  "zoneName": "example.com",
  "rules": {
    "custom": [
      {
        "ref": "cfsmx_block_dangerous_and_invalid_ws",
        "description": "cfsmx_block_dangerous_and_invalid_ws",
        "action": "block",
        "enabled": true,
        "expression": "(http.host in {\"panel.example.com\" \"ingest.example.com\"}) and (http.request.uri.path in {\"/__do/health\" \"/clearHistory\" \"/updateDatabase\"} or (http.request.uri.path eq \"/api/ws\" and not any(lower(http.request.headers[\"upgrade\"][*])[*] eq \"websocket\")) or lower(http.request.uri.path) contains \"..\" or lower(http.request.uri.path) contains \".env\" or lower(http.request.uri.path) contains \".git\" or lower(http.request.uri.path) contains \".php\" or lower(http.request.uri.path) contains \".map\")"
      },
      {
        "ref": "cfsmx_ingest_guard",
        "description": "cfsmx_ingest_guard",
        "action": "block",
        "enabled": true,
        "expression": "(http.host in {\"panel.example.com\" \"ingest.example.com\"}) and (((http.host in {\"panel.example.com\"}) and http.request.uri.path in {\"/update\" \"/u/ExamplePath\"}) or ((http.host in {\"ingest.example.com\"}) and not (http.request.uri.path in {\"/u/ExamplePath\"} and (http.user_agent eq \"cfsm\"))))"
      },
      {
        "ref": "cfsmx_path_allowlist",
        "description": "cfsmx_path_allowlist",
        "action": "block",
        "enabled": true,
        "expression": "(http.host in {\"panel.example.com\"}) and (not (http.request.uri.path in {\"/\" \"/admin\" \"/favicon.ico\" \"/robots.txt\" \"/manifest.json\" \"/manifest.webmanifest\" \"/apple-touch-icon.png\" \"/sw.js\" \"/theme\" \"/admin/api\" \"/mcp\" \"/install-agent.sh\" \"/install-agent.ps1\" \"/install.sh\"} or starts_with(http.request.uri.path, \"/api/\") or starts_with(http.request.uri.path, \"/assets/\") or starts_with(http.request.uri.path, \"/admin/assets/\") or starts_with(http.request.uri.path, \"/static/\") or starts_with(http.request.uri.path, \"/flags/\") or starts_with(http.request.uri.path, \"/os-icons/\") or starts_with(http.request.uri.path, \"/images/\") or starts_with(http.request.uri.path, \"/fonts/\") or starts_with(http.request.uri.path, \"/oauth/\") or starts_with(http.request.uri.path, \"/.well-known/oauth-\") or starts_with(http.request.uri.path, \"/.well-known/openid-\") or starts_with(http.request.uri.path, \"/mcp/\") or starts_with(http.request.uri.path, \"/cdn-cgi/\")))"
      }
    ],
    "rate": [
      {
        "ref": "cfsmx_edge_rate_limit",
        "description": "cfsmx_edge_rate_limit",
        "action": "block",
        "enabled": true,
        "expression": "(http.host in {\"panel.example.com\"}) and (not (http.request.uri.path in {\"/update\" \"/u/ExamplePath\"} or starts_with(http.request.uri.path, \"/cdn-cgi/\")) and (cf.worker.upstream_zone eq \"\" or cf.worker.upstream_zone ne \"example.com\"))",
        "ratelimit": {
          "characteristics": [
            "cf.colo.id",
            "ip.src"
          ],
          "period": 10,
          "requests_per_period": 60,
          "mitigation_timeout": 10
        }
      }
    ]
  },
  "custom": {
    "count": 1,
    "summary": [
      {
        "ref": "preserve",
        "description": "Existing rule",
        "action": "block"
      }
    ],
    "message": "将保留 1 条其他域名规则",
    "diff": {
      "before": [
        {
          "ref": "cfsmx_old",
          "action": "block",
          "expression": "(http.host eq \"panel.example.com\") and (http.request.uri.path eq \"/old\")"
        }
      ],
      "after": [
        {
          "ref": "cfsmx_block_dangerous_and_invalid_ws",
          "description": "cfsmx_block_dangerous_and_invalid_ws",
          "action": "block",
          "enabled": true,
          "expression": "(http.host in {\"panel.example.com\" \"ingest.example.com\"}) and (http.request.uri.path in {\"/__do/health\" \"/clearHistory\" \"/updateDatabase\"} or (http.request.uri.path eq \"/api/ws\" and not any(lower(http.request.headers[\"upgrade\"][*])[*] eq \"websocket\")) or lower(http.request.uri.path) contains \"..\" or lower(http.request.uri.path) contains \".env\" or lower(http.request.uri.path) contains \".git\" or lower(http.request.uri.path) contains \".php\" or lower(http.request.uri.path) contains \".map\")"
        },
        {
          "ref": "cfsmx_ingest_guard",
          "description": "cfsmx_ingest_guard",
          "action": "block",
          "enabled": true,
          "expression": "(http.host in {\"panel.example.com\" \"ingest.example.com\"}) and (((http.host in {\"panel.example.com\"}) and http.request.uri.path in {\"/update\" \"/u/ExamplePath\"}) or ((http.host in {\"ingest.example.com\"}) and not (http.request.uri.path in {\"/u/ExamplePath\"} and (http.user_agent eq \"cfsm\"))))"
        },
        {
          "ref": "cfsmx_path_allowlist",
          "description": "cfsmx_path_allowlist",
          "action": "block",
          "enabled": true,
          "expression": "(http.host in {\"panel.example.com\"}) and (not (http.request.uri.path in {\"/\" \"/admin\" \"/favicon.ico\" \"/robots.txt\" \"/manifest.json\" \"/manifest.webmanifest\" \"/apple-touch-icon.png\" \"/sw.js\" \"/theme\" \"/admin/api\" \"/mcp\" \"/install-agent.sh\" \"/install-agent.ps1\" \"/install.sh\"} or starts_with(http.request.uri.path, \"/api/\") or starts_with(http.request.uri.path, \"/assets/\") or starts_with(http.request.uri.path, \"/admin/assets/\") or starts_with(http.request.uri.path, \"/static/\") or starts_with(http.request.uri.path, \"/flags/\") or starts_with(http.request.uri.path, \"/os-icons/\") or starts_with(http.request.uri.path, \"/images/\") or starts_with(http.request.uri.path, \"/fonts/\") or starts_with(http.request.uri.path, \"/oauth/\") or starts_with(http.request.uri.path, \"/.well-known/oauth-\") or starts_with(http.request.uri.path, \"/.well-known/openid-\") or starts_with(http.request.uri.path, \"/mcp/\") or starts_with(http.request.uri.path, \"/cdn-cgi/\")))"
        }
      ]
    }
  },
  "rate": {
    "count": 0,
    "summary": [],
    "message": "将保留 0 条其他域名规则",
    "diff": {
      "before": [],
      "after": [
        {
          "ref": "cfsmx_edge_rate_limit",
          "description": "cfsmx_edge_rate_limit",
          "action": "block",
          "enabled": true,
          "expression": "(http.host in {\"panel.example.com\"}) and (not (http.request.uri.path in {\"/update\" \"/u/ExamplePath\"} or starts_with(http.request.uri.path, \"/cdn-cgi/\")) and (cf.worker.upstream_zone eq \"\" or cf.worker.upstream_zone ne \"example.com\"))",
          "ratelimit": {
            "characteristics": [
              "cf.colo.id",
              "ip.src"
            ],
            "period": 10,
            "requests_per_period": 60,
            "mitigation_timeout": 10
          }
        }
      ]
    }
  }
}
```

</details>

若缺少 Token、Zone Read 或 Zone WAF 读取权限，仍展示规则供手动复制。Zone 未确认时限流的 upstream_zone 临时取面板域名最后两段，多级公共后缀尤其要人工核对。只在预览成功并确认目标站点后启用同步。

### 同步 cf_waf_apply

仅替换 ref 以 cfsmx_ 开头的规则，其他规则保留原顺序和属性。分阶段写入前再次读取比对。出现 changed 时停止并重新预览。Cloudflare [整表更新接口](https://developers.cloudflare.com/ruleset-engine/rulesets-api/update/) 会替换整个规则列表，请避免同时从其他控制台编辑。两个阶段之间没有事务，失败时也要核对 written，随后重新预览。

```json
{
  "action": "cf_waf_apply"
}
```

<details><summary>完整响应</summary>


```json
{
  "success": true,
  "warnings": [],
  "written": [
    "custom",
    "rate"
  ],
  "preflight": {
    "zone": true,
    "custom": true,
    "rate": true,
    "write": "unverified"
  },
  "zoneName": "example.com",
  "rules": {
    "custom": [
      {
        "ref": "cfsmx_block_dangerous_and_invalid_ws",
        "description": "cfsmx_block_dangerous_and_invalid_ws",
        "action": "block",
        "enabled": true,
        "expression": "(http.host in {\"panel.example.com\" \"ingest.example.com\"}) and (http.request.uri.path in {\"/__do/health\" \"/clearHistory\" \"/updateDatabase\"} or (http.request.uri.path eq \"/api/ws\" and not any(lower(http.request.headers[\"upgrade\"][*])[*] eq \"websocket\")) or lower(http.request.uri.path) contains \"..\" or lower(http.request.uri.path) contains \".env\" or lower(http.request.uri.path) contains \".git\" or lower(http.request.uri.path) contains \".php\" or lower(http.request.uri.path) contains \".map\")"
      },
      {
        "ref": "cfsmx_ingest_guard",
        "description": "cfsmx_ingest_guard",
        "action": "block",
        "enabled": true,
        "expression": "(http.host in {\"panel.example.com\" \"ingest.example.com\"}) and (((http.host in {\"panel.example.com\"}) and http.request.uri.path in {\"/update\" \"/u/ExamplePath\"}) or ((http.host in {\"ingest.example.com\"}) and not (http.request.uri.path in {\"/u/ExamplePath\"} and (http.user_agent eq \"cfsm\"))))"
      },
      {
        "ref": "cfsmx_path_allowlist",
        "description": "cfsmx_path_allowlist",
        "action": "block",
        "enabled": true,
        "expression": "(http.host in {\"panel.example.com\"}) and (not (http.request.uri.path in {\"/\" \"/admin\" \"/favicon.ico\" \"/robots.txt\" \"/manifest.json\" \"/manifest.webmanifest\" \"/apple-touch-icon.png\" \"/sw.js\" \"/theme\" \"/admin/api\" \"/mcp\" \"/install-agent.sh\" \"/install-agent.ps1\" \"/install.sh\"} or starts_with(http.request.uri.path, \"/api/\") or starts_with(http.request.uri.path, \"/assets/\") or starts_with(http.request.uri.path, \"/admin/assets/\") or starts_with(http.request.uri.path, \"/static/\") or starts_with(http.request.uri.path, \"/flags/\") or starts_with(http.request.uri.path, \"/os-icons/\") or starts_with(http.request.uri.path, \"/images/\") or starts_with(http.request.uri.path, \"/fonts/\") or starts_with(http.request.uri.path, \"/oauth/\") or starts_with(http.request.uri.path, \"/.well-known/oauth-\") or starts_with(http.request.uri.path, \"/.well-known/openid-\") or starts_with(http.request.uri.path, \"/mcp/\") or starts_with(http.request.uri.path, \"/cdn-cgi/\")))"
      }
    ],
    "rate": [
      {
        "ref": "cfsmx_edge_rate_limit",
        "description": "cfsmx_edge_rate_limit",
        "action": "block",
        "enabled": true,
        "expression": "(http.host in {\"panel.example.com\"}) and (not (http.request.uri.path in {\"/update\" \"/u/ExamplePath\"} or starts_with(http.request.uri.path, \"/cdn-cgi/\")) and (cf.worker.upstream_zone eq \"\" or cf.worker.upstream_zone ne \"example.com\"))",
        "ratelimit": {
          "characteristics": [
            "cf.colo.id",
            "ip.src"
          ],
          "period": 10,
          "requests_per_period": 60,
          "mitigation_timeout": 10
        }
      }
    ]
  },
  "custom": {
    "count": 1,
    "summary": [
      {
        "ref": "preserve",
        "description": "Existing rule",
        "action": "block"
      }
    ],
    "message": "将保留 1 条其他域名规则",
    "diff": {
      "before": [
        {
          "ref": "cfsmx_old",
          "action": "block",
          "expression": "(http.host eq \"panel.example.com\") and (http.request.uri.path eq \"/old\")"
        }
      ],
      "after": [
        {
          "ref": "cfsmx_block_dangerous_and_invalid_ws",
          "description": "cfsmx_block_dangerous_and_invalid_ws",
          "action": "block",
          "enabled": true,
          "expression": "(http.host in {\"panel.example.com\" \"ingest.example.com\"}) and (http.request.uri.path in {\"/__do/health\" \"/clearHistory\" \"/updateDatabase\"} or (http.request.uri.path eq \"/api/ws\" and not any(lower(http.request.headers[\"upgrade\"][*])[*] eq \"websocket\")) or lower(http.request.uri.path) contains \"..\" or lower(http.request.uri.path) contains \".env\" or lower(http.request.uri.path) contains \".git\" or lower(http.request.uri.path) contains \".php\" or lower(http.request.uri.path) contains \".map\")"
        },
        {
          "ref": "cfsmx_ingest_guard",
          "description": "cfsmx_ingest_guard",
          "action": "block",
          "enabled": true,
          "expression": "(http.host in {\"panel.example.com\" \"ingest.example.com\"}) and (((http.host in {\"panel.example.com\"}) and http.request.uri.path in {\"/update\" \"/u/ExamplePath\"}) or ((http.host in {\"ingest.example.com\"}) and not (http.request.uri.path in {\"/u/ExamplePath\"} and (http.user_agent eq \"cfsm\"))))"
        },
        {
          "ref": "cfsmx_path_allowlist",
          "description": "cfsmx_path_allowlist",
          "action": "block",
          "enabled": true,
          "expression": "(http.host in {\"panel.example.com\"}) and (not (http.request.uri.path in {\"/\" \"/admin\" \"/favicon.ico\" \"/robots.txt\" \"/manifest.json\" \"/manifest.webmanifest\" \"/apple-touch-icon.png\" \"/sw.js\" \"/theme\" \"/admin/api\" \"/mcp\" \"/install-agent.sh\" \"/install-agent.ps1\" \"/install.sh\"} or starts_with(http.request.uri.path, \"/api/\") or starts_with(http.request.uri.path, \"/assets/\") or starts_with(http.request.uri.path, \"/admin/assets/\") or starts_with(http.request.uri.path, \"/static/\") or starts_with(http.request.uri.path, \"/flags/\") or starts_with(http.request.uri.path, \"/os-icons/\") or starts_with(http.request.uri.path, \"/images/\") or starts_with(http.request.uri.path, \"/fonts/\") or starts_with(http.request.uri.path, \"/oauth/\") or starts_with(http.request.uri.path, \"/.well-known/oauth-\") or starts_with(http.request.uri.path, \"/.well-known/openid-\") or starts_with(http.request.uri.path, \"/mcp/\") or starts_with(http.request.uri.path, \"/cdn-cgi/\")))"
        }
      ]
    }
  },
  "rate": {
    "count": 0,
    "summary": [],
    "message": "将保留 0 条其他域名规则",
    "diff": {
      "before": [],
      "after": [
        {
          "ref": "cfsmx_edge_rate_limit",
          "description": "cfsmx_edge_rate_limit",
          "action": "block",
          "enabled": true,
          "expression": "(http.host in {\"panel.example.com\"}) and (not (http.request.uri.path in {\"/update\" \"/u/ExamplePath\"} or starts_with(http.request.uri.path, \"/cdn-cgi/\")) and (cf.worker.upstream_zone eq \"\" or cf.worker.upstream_zone ne \"example.com\"))",
          "ratelimit": {
            "characteristics": [
              "cf.colo.id",
              "ip.src"
            ],
            "period": 10,
            "requests_per_period": 60,
            "mitigation_timeout": 10
          }
        }
      ]
    }
  },
  "mitigationTimeout": 10
}
```

</details>

自定义规则容量按 5 条计算。超限返回 error 为 slots，conflict 例如下方对象，建议压缩合并或手工调整。限流名额被占时返回 rateLimitSkipped 为 occupied_by_other_rule，warnings 给出提示。限流仅在参数错误明确涉及 mitigation_timeout 时从 10 秒重试 60 秒，成功后读取 mitigationTimeout。

```json
{
  "phase": "custom",
  "used": 3,
  "remaining": 2,
  "required": 3
}
```

### 撤销 cf_waf_remove

移除两个阶段中全部 cfsmx_ 规则。有混合归属的限流规则时只移除己方规则。保留其他规则、DNS、Workers Route 和站点设置。

```json
{
  "action": "cf_waf_remove"
}
```

<details><summary>完整响应</summary>


```json
{
  "success": true,
  "warnings": [],
  "written": [
    "custom"
  ],
  "preflight": {
    "zone": true,
    "custom": true,
    "rate": true,
    "write": "unverified"
  },
  "zoneName": "example.com",
  "custom": {
    "count": 1,
    "summary": [
      {
        "ref": "preserve",
        "description": "Existing rule",
        "action": "block"
      }
    ],
    "message": "将保留 1 条其他域名规则",
    "diff": {
      "before": [
        {
          "ref": "cfsmx_old",
          "action": "block",
          "expression": "(http.host eq \"panel.example.com\") and (http.request.uri.path eq \"/old\")"
        }
      ],
      "after": []
    }
  },
  "rate": {
    "count": 0,
    "summary": [],
    "message": "将保留 0 条其他域名规则",
    "diff": {
      "before": [],
      "after": []
    }
  }
}
```

</details>

### 隐藏域建路 cf_ingest_route_provision

script 默认为 cf-server-monitor，接受 1–63 位 ASCII 字母数字、下划线和连字符。必须使用独立一级子域，并确认现有通配证书有效。只创建代理 AAAA 100:: 和 [Workers Route](https://developers.cloudflare.com/workers/configuration/routing/routes/)，不调用 Custom Domain 或证书 API。手动操作前先核实已有记录归属。

```json
{
  "action": "cf_ingest_route_provision",
  "script": "cf-server-monitor"
}
```

<details><summary>完整响应</summary>


```json
{
  "success": true,
  "warnings": [],
  "written": [],
  "preflight": {
    "zone": true,
    "custom": false,
    "rate": false,
    "write": "unverified"
  },
  "manual": [
    "在 DNS 添加代理 AAAA ingest.example.com → 100::",
    "在 Workers Routes 添加 ingest.example.com/* → cf-server-monitor"
  ],
  "zoneName": "example.com",
  "dns": "created",
  "route": "created"
}
```

</details>

dns 和 route 各自可能是 pending、existing 或 created。遇到其他 DNS 时返回 dns_conflict 和 dns=skipped，其他路由冲突返回 route_conflict。权限错误读取 permission 和 manual 两步指引。若 DNS 已创建而路由写入失败，再次提交会识别已存在记录。

### 实时状态 surge_shield_status

```json
{"action":"surge_shield_status"}
```

```json
{
  "success": true,
  "mode": "auto",
  "active": true,
  "reason": "ws_concurrent",
  "triggerReason": "ws_concurrent",
  "triggeredAt": 1800000000000,
  "shieldActiveUntil": 1800000300000,
  "retryAfterSec": 272,
  "snapshotTtlSec": 45,
  "manual": false,
  "adminWs": 2,
  "guestWs": 0,
  "connects10s": 0,
  "degradedRequests": 31,
  "isolateRequests10s": 47,
  "isolateDegradedRequests": 125
}
```

时间戳为 Unix 毫秒，间隔单位为秒。展示以 active 和 reason 为准。triggerReason、triggeredAt、shieldActiveUntil 可保留上一次触发的信息。永久静态没有到期时间，retryAfterSec 为快照周期。adminWs 包含已验证的管理员、App 和 API 连接。guestWs 不含探针。connects10s 是 DO 的游客建连计数。degradedRequests 统计本次 DO 唤醒后被关闭或拒绝的游客连接。isolateRequests10s 和 isolateDegradedRequests 仅反映当前 Worker 实例，不能相加当作全站请求总量。后台仅在可见时轮询。

### 临时覆盖 surge_shield_override

```json
{"action":"surge_shield_override","command":"force","minutes":15}
```

```json
{
  "success": true,
  "mode": "auto",
  "active": true,
  "reason": "manual",
  "triggerReason": "manual",
  "triggeredAt": 1800000000000,
  "shieldActiveUntil": 1800000900000,
  "retryAfterSec": 900,
  "snapshotTtlSec": 45,
  "manual": true,
  "adminWs": 2,
  "guestWs": 0,
  "connects10s": 0,
  "degradedRequests": 31,
  "isolateRequests10s": 0,
  "isolateDegradedRequests": 125
}
```

`minutes` 必须是 1–1440 的 JSON 整数，建议提供 15、30、60 分钟。force 不修改持久模式，off 也可强制保护。解除会清除全局和当前实例的熔断计时及窗口，不改变 always_static 的永久策略。错误码为 invalid_override 或 shield_unavailable。

```json
{"action":"surge_shield_override","command":"release"}
```

```json
{
  "success": true,
  "mode": "auto",
  "active": false,
  "reason": "",
  "triggerReason": "",
  "triggeredAt": 0,
  "shieldActiveUntil": 0,
  "retryAfterSec": 0,
  "snapshotTtlSec": 45,
  "manual": false,
  "adminWs": 2,
  "guestWs": 0,
  "connects10s": 0,
  "degradedRequests": 31,
  "isolateRequests10s": 0,
  "isolateDegradedRequests": 125
}
```

## 公开接口和实时恢复

管理员会话、X-App-Password 和有效的 API 凭据不计入游客峰值。认证标记由 Worker 生成，客户端不能自行声明。访客仍受私有站点、隐藏节点、Turnstile 和历史时间范围限制。App 和 API 实时连接不获得管理员专属 IP 字段。

- `GET /api/config`、`GET /api/servers`、`GET /api/server?id=...` 在静态态为原对象追加顶层 `shield`。列表和详情共享公开快照，不传实时回放，列表不扫描探测历史。仅冷启动、失效或到期时构建快照，使用缓存的站点与外观配置。已有设置缓存按自身 TTL 刷新。
- `GET /api/history/all?id=...&hours=1` 正常返回数组。always_static 对公开节点仍允许查询 24 小时内历史并使用原缓存，跳过 DO，保留首页延迟。自动熔断期间返回下方对象，只有内存已知节点公开且历史仍热时返回缓存数组并设置 `shieldDegraded:false`，否则返回空数据。主题应显示“历史暂缓”，避免反复补查。
- `GET /api/ws` 握手暂停返回 HTTP 503，`Retry-After` 值与 `shield.retryAfterSec` 相同。已连接的游客先收到 JSON 文本帧再收到关闭码 **4008**。原有 4002 表示连接时长到期，保持原逻辑。

```json
{"data":[],"shieldDegraded":true,"shield":{"active":true,"mode":"auto","reason":"request_burst","snapshotTtlSec":45,"retryAfterSec":240}}
```

```json
{"error":"realtime_paused","shield":{"active":true,"mode":"always_static","reason":"always_static","snapshotTtlSec":45,"retryAfterSec":45}}
```

```json
{"type":"shield_mode","active":true,"mode":"auto","reason":"ws_connect_burst","snapshotTtlSec":45,"retryAfterSec":300}
```

1. 按站点维护状态。检测到 active、shield_mode、4008 或握手 503 后，取消该站点重连、心跳和旧回放，停止所有订阅组，保留最后观测结果。浏览器常将握手失败表现为 1006，重试前通过带原凭据的列表或详情请求检查 shield。
2. 每站点只运行一个定时器，按 snapshotTtlSec 低频刷新列表或详情，缺失时使用 45 秒。提示游客当前处于静态保护，登录后恢复实时。隐藏标签暂停拉取，卸载时取消定时器。网络错误不代表恢复。有效响应不再包含活动 shield 时重建订阅并补取详情历史。
3. 模式为 auto 时，Worker 仅统计游客 GET 的列表、详情、历史、WS、配置和 /theme。10 秒内严格超过阈值触发 request_burst，持续高峰每 30 秒至多通知 DO 一次。冷却到期且窗口计数低于阈值的 30% 才恢复。DO 并发、建连分别触发 ws_concurrent、ws_connect_burst。全局状态通过现有实时查询和 WS 握手传播。为了避免每个请求访问 DO，其他已经静态的实例可能要等本地计时结束才看到提前解除。
4. 主题打包前核对公开资源路径。面板允许 /、/admin、/favicon.ico、/robots.txt、/manifest.json、/manifest.webmanifest、/apple-touch-icon.png、/sw.js、/theme、/admin/api、/mcp、/install-agent.sh、/install-agent.ps1、/install.sh 和未封口的上报入口。允许前缀为 /api/、/assets/、/admin/assets/、/static/、/flags/、/os-icons/、/images/、/fonts/、/oauth/、/.well-known/oauth-、/.well-known/openid-、/mcp/、/cdn-cgi/。危险路径和非 WS 的 /api/ws 仍被拦截。静态资源可以绕过 Worker，独立上报域的静态隔离依靠 Edge 规则，保持默认资源优先路由。

---

## Item 100 阶段 1 契约：旧外置 Emerald Light 无缝回落与 `cfsm` → `cfsmx` 四级双轨兼容

### 1. 旧外置 Emerald Light 自动回落内置版

后端新增 `src/shared/themeFallback.js`（并由 `src/utils/settings.js` 重新导出），精准识别指向 `tanpengsccd/cf-server-monitor-theme-emerald-light` 的 `theme_url` 或 `admin_theme`（大小写不敏感，兼容 `github.com/<owner>/<repo>/tree/...` 与 `raw.githubusercontent.com/<owner>/<repo>/...`），绝不误伤任何其他第三方 GitHub 主题：

- **渲染侧（`src/handlers/frontend.js`）**：当 `theme_url`、`admin_theme`（含 `admin_theme = "follow"` 跟随 `theme_url`）或预览参数命中旧外置 Emerald Light 地址时，直接从 `env.ASSETS` 渲染内置 `dashboard.html`，**零 `raw.githubusercontent.com` 外网回源**；旧客户端缓存请求的 `/assets/*` 或 `/admin/assets/*` 直接返回 `404`，不向 GitHub 发起无效代理。
- **管理端只读检测标志**：
  - `POST /admin/api`（`{"action":"get_settings"}`）顶层返回：
    ```json
    {
      "success": true,
      "settings": { "...": "..." },
      "legacy_emerald_theme_detected": true,
      "legacy_emerald_theme_fields": ["theme_url"],
      "api_secret_masked": "••••••",
      "api_secret_configured": true
    }
    ```
  - `GET /api/v1/settings`（及 MCP `cfsmx_get_settings`）在 `data` 顶层同步返回 `legacy_emerald_theme_detected: boolean` 与 `legacy_emerald_theme_fields: string[]`（可能取值为 `[]`、`["theme_url"]`、`["admin_theme"]`、`["theme_url","admin_theme"]`）。
  - **公开接口隔离红线**：`GET /api/config` **绝对不返回** `legacy_emerald_theme_detected`、`legacy_emerald_theme_fields` 或任何旧仓库 URL；匿名访问 `/api/config` 时，若 `admin_theme` 命中旧外置 Emerald Light，`admin_theme` 投影为 `"builtin"` 且 `admin_theme_mode` 为 `"builtin"`。
  - **保存容错**：`save_settings` 与 `PATCH /api/v1/settings` 在收到旧外置 Emerald Light URL 时跳过对 GitHub 的外网连通性探测（避免旧仓库归档后阻塞用户保存其他配置）；清空旧地址直接传 `theme_url: ""` 或 `admin_theme: "builtin"`。
- **阶段 2 主题商店 UI 提示约定**：当 `legacy_emerald_theme_detected === true` 时，展示温和提示「检测到旧版 Emerald Light 外置地址，系统已自动无缝回落内置版（零外网回源），可一键清空旧地址」，点击一键清空时按 `legacy_emerald_theme_fields` 将 `theme_url` 置 `""`、将 `admin_theme` 置 `"builtin"`。

### 2. 共享模块解耦（`src/shared/`）

- `src/shared/installCommand.js` & `src/shared/instanceCommand.js`：前后端共用安装/卸载/自动发现命令生成与实例名校验，`src/services/assetManager.js` 直接引用 `../shared/installCommand.js`（不再反向依赖 `src/frontend/`）。
- `src/shared/backup.js`：前后端共用便携备份格式构造与解析。导出默认 `format: "cfsmx-backup"`、`version: 1`；`parseServerBackup` 兼容 `cfsmx-backup`、`cfsm-backup`、历史无 `format` 字段对象及早期纯数组 JSON。
- `src/shared/themeFallback.js`：导出 `isLegacyBuiltinEmeraldThemeUrl`、`detectLegacyEmeraldThemeFields`、`getLegacyEmeraldThemeStatus`。

### 3. 全链路 `cfsm` → `cfsmx` 双轨协议矩阵（发新 `cfsmx`，静默接旧 `cfsm`）

| 维度 | 新版下发（Primary） | 兼容回退（Legacy） | 说明 |
| --- | --- | --- | --- |
| 管理员会话 Cookie | `cfsmx_auth` | 读取回退 `cfsm_auth` | 登出同时清除新旧两个 Cookie |
| WAF UA 降噪 Cookie | `cfsmx_ua` | 登录双发 `cfsm_ua`，读取回退 `cfsm_ua` | 保护现网 `http.cookie contains "cfsm_ua="` WAF 规则不失效；登出同时清除两者 |
| Turnstile 票据 Cookie | `cfsmx_ts` | 读取回退 `cfsm_ts` | 同源 Cookie 自动平滑过渡 |
| 主题预览 Cookies | `cfsmx_theme_preview` / `cfsmx_admin_theme_preview` / `cfsmx_theme_preview_auth` | 读取回退旧 `cfsm_*` 名称 | 清理预览时同时清除新旧两套 |
| OAuth CSRF Cookie | `cfsmx_oauth_csrf` | 读取回退 `cfsm_oauth_csrf` | 授权完成/拒绝时同时清除新旧两套 |
| WS Turnstile 子协议 | `cfsmx-v1` / `cfsmx-ts.<ticket>` | `cfsm-v1` / `cfsm-ts.<ticket>` | Worker 与 DO 按客户端请求版本原样回显 `Sec-WebSocket-Protocol` |
| Worker ↔ DO 内部头 | `X-CFSMX-Timeout` / `X-CFSMX-Client-IP` / `X-CFSMX-View` / `X-CFSMX-Authenticated` / `X-CFSMX-Shield-Config` / `X-CFSMX-Shield-State` | 同 Bundle 原子升级 | — |
| Theme 内部头 / 缓存 / UA | `X-CFSMX-Theme-Asset`、`X-CFSMX-Theme-Source`、`https://cfsmx-theme-cache.local/`、`CFSMX-Theme-Proxy` / `Store` / `Validate` | 清理层同时剥离旧 `X-CFSM-Theme-Asset` | — |
| API Token 前缀 | 新签发 `cfsmx_<rand>` | 鉴权同时放行 `cfsmx_` 与 `cfsm_` | 现网 D1 已有 `cfsm_` Token 零失效 |
| OAuth 2.1 前缀与盐 | `cfsmx_oat.` / `cfsmx_ort.` / `cfsmx_cid.` / `cfsmx_code.` / `cfsmx_ocsrf.` / `cfsmx_cs_` + `:cfsmx_oauth_v1` | 验签同时兼容 `cfsm_*` + `:cfsm_oauth_v1` | 现网已注册 OAuth 客户端与已签发 Refresh Token 零中断 |
| REST v1 作用域响应头 | `X-CFSMX-Token-Scope` | 同步下发并 CORS 暴露 `X-CFSM-Token-Scope` | uTools 插件与新集成双通 |
| MCP Server (`/mcp`) | `serverInfo.name = "cfsmx-mcp"`、`tools/list` 暴露 22 个 `cfsmx_*` 工具、资源前缀 `cfsmx://` | `tools/call` 静默将 `cfsm_<suffix>` 映射至 `cfsmx_<suffix>`；`resources/read` 静默兼容 `cfsm://` | 不重复列出 44 个工具 |
| MCP Stdio 桥接 | `cfsmx-mcp-bridge` / `cfsmx-mcp-multisite`、`cfsmx_list_sites`、`CFSMX_*` 环境变量 | 兼容 `cfsm_list_sites`、`cfsm://`、`CFSM_*` 环境变量 | 优先读 `CFSMX_*`，缺失时回退 `CFSM_*` |
| Agent 引导脚本环境变量 | `CFSMX_REPORT_URL` | 回退兼容 `CFSM_REPORT_URL` | 覆盖 `public/install-agent.sh` 与 `public/install-agent.ps1` |
| DDNS 注释 | `#CFSMX 自动修改,于[YYYY-MM-DD HH:mm:ss]` / `#CFSMX 手动修改,于[...]` | — | — |
| 便携备份格式 | `format: "cfsmx-backup"` | `parseServerBackup` 兼容 `cfsm-backup` 及无 `format` 历史 JSON | `src/shared/backup.js` |

### 4. Tier 3B 严格冻结清单（阶段 2 及后续严禁改动）

| 类别 | 冻结值 | 冻结原因 |
| --- | --- | --- |
| 上游 Go 探针源 | `huilang-me/cfsm-agent`、`ghcr.io/huilang-me/cfsm-agent:*` | 上游探针二进制与容器镜像发布源 |
| 探针 HTTP 协议头 | `X-CFSM-Secret`、`X-CFSM-Auto-Discovery`、`X-CFSM-Server-Id`、`X-CFSM-Agent-Status` | 现网已部署 Go/Shell/PS 探针硬编码协议头 |
| 探针默认 UA | `DEFAULT_USER_AGENT = 'cfsm'` | 上游探针默认 UA 及现网 Edge/WAF 规则匹配值 |
| 专用 Linux 用户与枚举 | Linux 用户 `cfsm`、`install_mode: 'cfsm-user'`、`cf-probe` 服务名 | 已有 VPS 权限隔离与卸载命令契约 |
| 旧版 Windows 探针 | `public/cf-server-monitor.ps1`、`*cf-server-monitor*` 进程匹配 | Windows 定时任务与卸载脚本匹配依赖 |
| Cloudflare 基础设施 | `wrangler.toml`：`name = "cf-server-monitor"`、`database_name = "server-monitor-db"`、DO `METRICS_BROADCASTER`、仅三绑定（无 KV / 无全局 `run_worker_first` / `workers_dev = false` / `preview_urls = false`）；`cfEdgeProtection.js` 默认 script `'cf-server-monitor'` | 避免重部署产生孤立 Worker/D1/DO 实例或破坏现网 Workers Route |
| WebAuthn Passkey `userID` | `new TextEncoder().encode('cfsm-admin')` | 变更会导致现网已注册 Passkey 无法匹配同一用户实体 |
| 上游第三方主题商店 URL | `https://raw.githubusercontent.com/huilang-me/CFSM-Theme-Store/refs/heads/main/themes.json` | 保持社区主题商店清单可读 |

---

## Item 103 阶段 1：多渠道并行通知后端契约

共享单源模块：`src/shared/notificationChannels.js`（零外部依赖，前后端共用常量、归一化、校验、掩码与回填逻辑）；调度与并发引擎：`src/services/notification.js`。

### 1. 存储模型与 11 种显式渠道 Schema（`notification_channels`）

- 持久化于 D1 `settings.site_options.notification_channels`（JSON 字符串，默认 `""` 表示尚未迁移的老站点，按老字段自动合成；新 UI / API 保存后为 JSON 数组字符串，如 `"[]"` 或 `"[{...}]"`，上限 **20 条**）。
- 已加入 `SETTINGS_EXCLUDED_FIELDS`（不随便携 JSON 导入导出泄露密钥）与 `LEGACY_FALLBACK_EXEMPT_FIELDS`（避免老站每次刷新设置多一次兼容查询）。
- 公开接口 `GET /api/config` **绝对不暴露 `notification_channels`**。

单条渠道对象结构：

```json
{
  "id": "ch_telegram_1",
  "type": "telegram",
  "name": "主告警群",
  "enabled": true,
  "config": {
    "bot_token": "cfsm_demo_token_placeholder",
    "chat_id": "-1001234567890"
  }
}
```

11 种显式通道 `config` 字段、校验规则与敏感子字段清单：

| `type` | 默认名称 | `config` 字段 | 敏感子字段（REST/MCP 掩码） | 归一化与 Layer 1 校验规则 |
| --- | --- | --- | --- | --- |
| `telegram` | `Telegram` | `bot_token`, `chat_id` | `bot_token` | 两者必填，禁止空白与控制字符 |
| `feishu` | `飞书` | `webhook_url` | `webhook_url` | 须为 `http(s)://`，域名限定 `open.feishu.cn` / `*.feishu.cn` / `*.larksuite.com` |
| `dingtalk` | `钉钉` | `webhook_url` | `webhook_url` | 须为 `http(s)://`，域名限定 `oapi.dingtalk.com` / `api.dingtalk.com` |
| `wecom` | `企业微信` | `webhook_url` | `webhook_url` | 须为 `http(s)://`，域名限定 `qyapi.weixin.qq.com` |
| `bark` | `Bark` | `url` | `url` | 自动剥离 `bark:` 前缀；纯 `<key>` 自动拼 `https://api.day.app/<key>`；支持自建 `https://host/<key>` |
| `smtp` | `SMTP 邮件` | `host`, `port`, `secure`, `user`, `pass`, `from`, `to` | `pass` | `secure` 限定 `auto\|tls\|starttls`；**硬禁止 25 端口**；非 `465`/`587` 须显式 `tls`/`starttls`；`from` 留空回退 `user`；`to` 支持逗号分隔或数组，均须合法邮箱；兼容 `parseSmtpUri` / `buildSmtpUri` |
| `serverchan` | `Server酱` | `send_key` | `send_key` | 自动剥离 `server:` 前缀；支持 `SCT...` / `sctp...` / `scx-...`、官方推送 URL 及自定义 `https://...`；所有报错自动脱敏不回显 Key |
| `wxpusher` | `WxPusher` | `spt` | `spt` | 支持纯 `SPT_...` 或完整 `https://wxpusher.zjiecode.com/api/send/message/SPT_...` 自动提取 `SPT_...` |
| `gotify` | `Gotify` | `server_url`, `app_token` | `app_token` | 粘贴完整 `https://host/message?token=xxx` 进 `server_url` 时自动拆分为干净 `server_url` + `app_token` |
| `onebot` | `OneBot` | `api_url`, `access_token`, `target_type`, `target_id` | `access_token` | `target_type` 为 `private\|group`；自动剥离 `onebot:` 前缀并拆分 `?access_token=`；**自动剥离 `target_id` 中历史 `group:`/`private:` 前缀**并按 `target_type` 拼 `/send_group_msg` 或 `/send_private_msg` |
| `webhook` | `Webhook` | `url`, `method`, `format`, `headers`, `body` | `url`, `headers` | `method` 为 `POST\|GET`，`format` 为 `json\|form\|text`，保留全部 `{{var}}` 模板渲染；JSON 格式 `headers` 必须为对象 |

### 2. 向后兼容合成、脱敏与掩码回填规则

1. **老 D1 零中断合成（`resolveNotificationChannels(settings)`）**：
   - 当 `settings.notification_channels` 为有效 JSON 数组（含显式清空保存的 `"[]"`）时，直接以该数组为准，不再回退老字段。
   - 当 `settings.notification_channels` 为空串/未定义时，自动从 `tg_bot_token`/`tg_chat_id` 与 `notification_webhook_*` 精准识别通道类型并合成结构化数组（固定 `id` 为 `legacy_<type>` / `legacy_webhook`）。
   - **防升级后意外群发**：若 `notification_webhook_enabled === "true"`，合成的 `legacy_webhook` 为 `enabled: true`，残留的内置渠道为 `enabled: false`；反之内置渠道为 `enabled: true`，残留 `legacy_webhook` 为 `enabled: false`。
2. **`get_settings` / `GET /api/v1/settings` / MCP `cfsmx_get_settings`**：
   - 均在 `settings.notification_channels` 中返回规范化后的**渠道数组**（老站未保存过也可直接渲染对应卡片，无需重填）。
   - 管理员 `get_settings` 仅对非密钥字段返回实际值，如渠道名称、类型和启用状态。通知凭据按[第 5.2 节](#secret-read-contract)首尾掩码。REST 和 MCP 默认执行相同脱敏规则。
3. **`save_settings` / `PATCH /api/v1/settings` 保存与掩码回填**：
   - `notification_channels` 接受 JSON 数组或 JSON 数组字符串；超过 20 条或 JSON 非法返回 HTTP 400。
   - 敏感子字段传入首尾掩码或旧哨兵 `***configured***` 时，按相同 `id` 和 `type` 回填 D1 原值。无法匹配时返回 HTTP 400。
   - 对所有 `enabled === true` 的渠道执行上述 Layer 1 合法性校验（如 SMTP 端口 25、非 465/587 `auto`、非法域名、缺 `chat_id`/`target_id` 等），不合法直接返回 HTTP 400。
   - 开启离线通知（`tg_notify`）、到期提醒（`expire_reminder`）或资源负载告警（`resource_alert_rules`）时，在多渠道模式下至少须存在 1 条 `enabled === true` 且合法的渠道（否则返回 `notificationChannelRequired` / `notification_channel_required`）。

### 3. 并发投递与测试通知接口（单通道 / 全通道）

- **并发投递**：`sendNotificationDetailed(settings, msgOrContext, context)` 通过 `Promise.allSettled()` 并发向全部 `enabled === true` 的渠道投递，单渠道超时/异常绝不阻断其余渠道，返回 `{ ok, total, succeeded, failed, results: [{ id, type, name, ok, error? }], error? }`；`sendNotification(...)` 保持原有约定（全成功返回 `undefined`，部分或全部失败返回逐渠道汇总错误文本）。
- **测试入口**：`POST /admin/api`（`action: "send_test_notification"`）、REST `POST /api/v1/notifications/test`（`full` scope，响应包在 `{"ok":true,"data":{...}}` 内）、MCP `cfsmx_send_test_notification`。支持 5 种请求模式：
  1. **单通道草稿测试**：传 `channel` 对象（强制临时启用测试，支持按 `id` 回填 `"***configured***"`）：
     ```json
     {"action":"send_test_notification","channel":{"id":"ch_bark_1","type":"bark","name":"iPhone","config":{"url":"***configured***"}}}
     ```
  2. **按 ID 测试单通道**：传 `channel_id`（可配草稿 `notification_channels`，省略则查 D1 已保存渠道；不存在返回 HTTP 404）：
     ```json
     {"action":"send_test_notification","channel_id":"ch_bark_1"}
     ```
  3. **全部已启用草稿并发测试**：传 `notification_channels` 数组（自动回填 `"***configured***"`）：
     ```json
     {"action":"send_test_notification","notification_channels":[{"id":"ch_1","type":"telegram","enabled":true,"config":{"bot_token":"***configured***","chat_id":"123456"}}]}
     ```
  4. **省略渠道参数（回退 D1）**：仅传 `{"action":"send_test_notification"}`（或 REST `{}`）即直接读取 D1 全部已启用渠道并发测试。
  5. **兼容老请求体**：仅传 `tg_bot_token` / `tg_chat_id` / `notification_webhook_*` 时保持 100% 向后兼容。
- **测试响应结构**（参数/配置校验失败返回 HTTP 400/404；实际投递后无论全成功、部分失败或全失败均返回 HTTP 200 及完整 `results` 逐通道回执，REST/MCP 同时附带兼容字段 `sent: boolean`）：

```json
{
  "success": false,
  "message": "testNotificationFailed: [飞书] 飞书通知发送失败: HTTP 500",
  "error": "testNotificationFailed: [飞书] 飞书通知发送失败: HTTP 500",
  "total": 2,
  "succeeded": 1,
  "failed": 1,
  "results": [
    { "id": "ch_tg_1", "type": "telegram", "name": "主告警群", "ok": true },
    { "id": "ch_fs_1", "type": "feishu", "name": "飞书", "ok": false, "error": "飞书通知发送失败: HTTP 500" }
  ]
}
```


---

## Item 110 阶段 1 契约：游客专用域隔离 + CF Account ID 自动发现与缓存持久化 + Turnstile 闭环 + 全链路首尾真脱敏

本节为阶段 2 前端（Codex）的权威后端契约，覆盖所有新增/变更的 `POST /admin/api` Action、REST `/api/v1/settings` 行为、HTTP `422` 错误码、D1 字段与首尾掩码规则。示例域名均使用 `panel.example.com`、`ingest.example.com`、`status.example.com`、`public.example.org`。

### 1. 新增 D1 字段（`settings.site_options`）

以下 3 个字段均为环境/凭证绑定字段，已加入 `SETTINGS_EXCLUDED_FIELDS`（不随便携 JSON 导入导出）与 `LEGACY_FALLBACK_EXEMPT_FIELDS`：

| 键 | 默认值 | 存储类型 | `get_settings` 下发形态 | 说明 |
| --- | --- | --- | --- | --- |
| `visitor_only_hosts` | `""` | 小写去重逗号分隔 FQDN 字符串（上限 10 个） | 字符串 | 游客专用域列表，空串表示未启用 |
| `cf_token_check_cache` | `""` | JSON 字符串（严禁含明文 Token，仅存 `tokenFingerprint`） | 校验通过的对象（含 `stale: false`）或 `null` | `get_settings` 实时比对 `tokenFingerprint === sha256_16(cloudflare_token)` 且 `accountId === cloudflare_account_id`，不一致或无 Token 时下发 `null` |
| `turnstile_managed_widget` | `""` | JSON 字符串 | 对象 `{ sitekey, name, managedByCfsmx, action, domains, updatedAt }` 或 `null` | 由 `turnstile_auto_setup`（`persist: true`）写入，供关闭确认弹窗识别归属与关联域名 |

### 2. 游客专用域（`visitor_only_hosts`）隔离与三域互斥 `HTTP 422`

共享纯逻辑模块：[visitorHost.js](../src/shared/visitorHost.js)（导出 `normalizeVisitorOnlyHosts`、`parseVisitorOnlyHosts`、`validateVisitorHostPolicy`、`isVisitorOnlyHost`、`isVisitorAllowedRequest`、`VISITOR_ONLY_HOSTS_MAX`）。

#### 保存校验与 `HTTP 422` 错误码

`POST /admin/api`（`action: "save_settings"`）返回 `HTTP 422` `{"success":false,"code":"...","error":"...","message":"..."}`；REST `PATCH /api/v1/settings` 返回 `HTTP 422` `{"ok":false,"error":{"code":"...","message":"..."}}`。校验始终基于**最终合并态**（无论修改 `visitor_only_hosts`、`agent_report_host`、`cf_waf_panel_hosts` 还是 `is_public` 都会触发）：

| 错误码 `code` | 触发条件 |
| --- | --- |
| `invalid_visitor_only_host` | 含非法 FQDN（协议/端口/路径/通配符/IP/`localhost`/空分段）或超过 10 个域名 |
| `visitor_host_self_lockout` | Tier 0 防自锁：包含当前管理员请求 `Host` |
| `visitor_host_conflict` | 三域互斥：与 `agent_report_host` 或 `cf_waf_panel_hosts` 任一项重合 |
| `visitor_host_requires_public` | 最终 `visitor_only_hosts` 非空且 `is_public === "false"` |

#### Worker 路由隔离与零认证穿透

- 复用 `loadReportSettings(env)`（120s Isolate singleflight 缓存，零额外 D1 读；保存 `site_options` 立即失效缓存）。
- 命中 `isVisitorOnlyHost(url.hostname, policy)` 时：
  - **严格仅放行**：`GET /`、`GET /static/*`、`GET /assets/*`（不含 `/admin/assets/*`）、`GET /flags/*`、`GET /os-icons/*`、`GET /favicon.ico`、`GET /manifest.json`、`GET /api/config`、`GET /theme`、`GET /api/server`、`GET /api/servers`、`GET /api/ws`、`GET /api/history/all`、`GET /api/history/archive`（以及静态资源/首页的 `HEAD` 和白名单路径的 `OPTIONS`）。
  - **其余全部路径一律返回空 `404`**：`/admin`、`/admin/`、`/admin/*`、`/admin/api`、`/admin/assets/*`、`/api/v1*`、`/mcp*`、`/api/mcp*`、`/.well-known/oauth-*`、`/.well-known/openid-*`、`/oauth/*`、`/__do/health`、`/install-agent.sh`、`/install-agent.ps1`、`/api/theme_options`、`/updateDatabase`、`/clearHistory`、`/update` 与动态 `agent_report_path`。
  - 构建时将两个公开安装包装脚本作为纯文本存放在静态目录。根路径安装入口须经过 Worker 的 Host 校验，避免 Static Assets 优先命中。
  - **强制剥离一切认证态**：无视管理员 Cookie、`Authorization: Bearer ...`、`X-API-Key`、`X-App-Password` 或 WS `?token=`；`GET /api/config` 强制返回 `visitor_only: true` 与 `authorization: false`；隐藏节点绝不返回；`hours > 24` 历史返回 `401`；WS 转发至 DO 前删除 `?token=` 及鉴权头，固定 `X-CFSMX-View: public`、`X-CFSMX-Authenticated: 0`；开启全局 Turnstile 时无法通过管理员会话或 App 口令绕过。

#### 游客域一键建路 `cf_visitor_route_provision`

`POST /admin/api`（需管理员会话或 `full` API 凭据），支持单域或全部已保存 `visitor_only_hosts` 自动反查各自 Cloudflare Zone（支持跨 Zone），幂等创建代理 `AAAA 100::` + Workers Route `<host>/* → cf-server-monitor`，遇 DNS/路由冲突硬拦截不覆盖。

```json
{
  "action": "cf_visitor_route_provision",
  "host": "status.example.com",
  "script": "cf-server-monitor"
}
```

省略 `host`（或传 `hosts: [...]`）时批量处理全部（或指定子集）已保存游客域。响应结构：

```json
{
  "success": true,
  "results": [
    {
      "host": "status.example.com",
      "zoneId": "zone_demo",
      "zoneName": "example.com",
      "dnsAction": "created",
      "routeAction": "created",
      "ok": true,
      "error": ""
    }
  ],
  "warnings": [],
  "written": ["status.example.com"]
}
```

#### 收紧 Edge WAF 规则与跨 Zone 分组同步

- 同 Zone 下的 `visitor_only_hosts` 与面板域完全分离，新增独立规则 `cfsmx_visitor_path_allowlist`（仅放行 `/`、`/favicon.ico`、`/manifest.json`、`/api/config`、`/theme`、`/api/server`、`/api/servers`、`/api/ws`、`/api/history/all`、`/api/history/archive` 及 `/static/`、`/assets/`、`/flags/`、`/os-icons/`、`/cdn-cgi/` 前缀，边缘即拦 `/admin*`、`/api/v1*`、`/mcp*`、`/oauth*`、`/install-agent*`、`/update*`），并纳入 `cfsmx_block_dangerous_and_invalid_ws` 与 `cfsmx_edge_rate_limit`（绝不波及同 Zone 无关域名）。
- 跨 Zone 的 `visitor_only_hosts` 在 `cf_waf_preview` / `cf_waf_apply` / `cf_waf_remove`（兼容别名 `cf_waf_rollback`）中按 Zone 自动分组处理，结果附于响应 `visitorZones: [{ zoneId, zoneName, hosts, success, error?, preflight, rules, custom, rate, written, warnings }]`，绝不触发主面板 Zone `zone_mismatch` 报错。

### 3. Cloudflare Account ID 自动发现 + `cf_token_check` 持久化校验

- `probeZones` 从 `GET /zones?status=active&per_page=50`（或单 Zone 查询）自动提取 `zone.account.{id,name}` 去重生成 `discoveredAccounts: [{ id, name }]`；若 `/zones` 返回空数组，轻量尝试 `GET /accounts?per_page=20` 兜底（401/403 静默降级）。
- 未显式传 `cloudflare_account_id` 时：
  - `discoveredAccounts.length === 1` → 自动采用该 Account ID 跑完 `analytics` + `turnstile`，响应返回 `resolvedAccountId`；
  - `discoveredAccounts.length > 1` → 若 D1 已保存 ID 在列表中则沿用，否则返回 `accountSelectionRequired: true` 与 `discoveredAccounts` 供前端下拉选择；
  - `discoveredAccounts.length === 0` → `analytics` / `turnstile` 标 `missing_account_id`。
- 管理动作 `cf_token_check` 和 REST `POST /api/v1/cloudflare/token-check` 均支持可选布尔 `persist`，默认 `false`。演练时禁止持久化。
  - 若 `tokenInvalid === true`（401 或认证彻底无效）：**绝不覆写 D1**，返回 `persisted: false`；
  - 若 Token 身份有效（即使部分可选权限缺失）且 `persist: true`：
    - 传入新明文 Token 时落库 `cloudflare_token` 并自动清空历史拆分令牌（`cf_dns_token=""`、`cf_waf_token=""`、`cf_dns_reuse_cf_token="true"`、`cf_waf_reuse_cf_token="true"`）；
    - 若已解析出 `resolvedAccountId`，落库 `cloudflare_account_id`。多账户待选择且原账户已不在候选中时清空旧绑定，刷新后仍可从缓存选择账户；
    - 计算 `tokenFingerprint = sha256_hex_16(effectiveToken)` 并持久化精简 `cf_token_check_cache`（零明文 Token）；
    - 响应新增：`persisted: true`、`resolvedAccountId`、`discoveredAccounts`、`accountSelectionRequired`、`tokenInvalid: false`、`allPassed`、`cloudflare_token_masked`、`cf_token_check_cache`（含 `stale: false`）。
- 手动通过 `save_settings` 或 `PATCH /api/v1/settings` 修改/清空 `cloudflare_token` 或 `cloudflare_account_id` 时，后端自动清空 `cf_token_check_cache`。

### 4. Turnstile 顶栏单一主开关后端闭环

#### 4.1 升级 `turnstile_auto_setup`（一键直存 + 游客域合并更新 + 零明文回传）

```json
{
  "action": "turnstile_auto_setup",
  "includeVisitorHosts": true,
  "scope": "login",
  "persist": true
}
```

- `includeVisitorHosts: true` 时自动合并当前请求管理域与 D1 已保存 `visitor_only_hosts`（去重上限 10 域）。
- 若命中已有 Widget 但缺少新增游客域，调用 `PUT /accounts/{account_id}/challenges/widgets/{sitekey}` 保留原域名并追加新域名（超 10 域上限则新建专用 Widget），返回 `action: "updated"`（否则 `"reused"` 或 `"created"`）。
- `persist: true` 时原子落库 `turnstile_site_key`、`turnstile_secret_key`、`turnstile_enabled`（`scope === "global"` 为 `"true"`，否则 `"false"`）、`turnstile_login_enabled: "true"`、`turnstile_managed_widget`。
- **严禁回传明文 `secret`**，统一返回：

```json
{
  "success": true,
  "persisted": true,
  "action": "created",
  "sitekey": "0x4AAAAAAA_demo_site_1",
  "secretMasked": "0x4A••••et_1",
  "domains": ["panel.example.com", "status.example.com"],
  "widgetName": "CFSMX (panel.example.com)",
  "scope": "login",
  "widget": {
    "name": "CFSMX (panel.example.com)",
    "domains": ["panel.example.com", "status.example.com"],
    "mode": "managed",
    "region": "world"
  },
  "managedWidget": {
    "sitekey": "0x4AAAAAAA_demo_site_1",
    "name": "CFSMX (panel.example.com)",
    "managedByCfsmx": true,
    "action": "created",
    "domains": ["panel.example.com", "status.example.com"],
    "updatedAt": "2026-12-21T13:00:00.000Z"
  }
}
```

#### 4.2 新增只读检查 `turnstile_inspect_widget`

供关闭二次确认弹窗展示是否波及其他域名（需管理员会话或 `full` API 凭据）：

```json
{ "action": "turnstile_inspect_widget" }
```

```json
{
  "success": true,
  "configured": true,
  "sitekey": "0x4AAAAAAA_demo_site_1",
  "widgetName": "CFSMX (panel.example.com)",
  "managedByCfsmx": true,
  "domains": ["panel.example.com", "status.example.com", "blog.example.com"],
  "otherDomains": ["blog.example.com"],
  "remoteChecked": true,
  "remoteExists": true
}
```

#### 4.3 新增关闭并删除远端 Widget `turnstile_disable_and_delete`

需管理员会话或 `full` API 凭据：

```json
{ "action": "turnstile_disable_and_delete", "forceLocalOnly": false }
```

- 默认调用 `DELETE /accounts/{account_id}/challenges/widgets/{sitekey}`（远端 `404` 视为幂等成功 `remoteNotFound: true`），随后清空 D1 `turnstile_site_key`、`turnstile_secret_key`、`turnstile_managed_widget` 并置 `turnstile_enabled = "false"`、`turnstile_login_enabled = "false"`。
- 远端删除失败且未传 `forceLocalOnly: true` 时**保留 D1 不清空**，返回：

```json
{
  "success": false,
  "remoteDeleteFailed": true,
  "canForceLocalOnly": true,
  "code": "turnstile_permission_denied",
  "error": "...",
  "message": "..."
}
```

### 5. 全链路后端首尾真脱敏与按需探针命令接口

共享模块：[secretMask.js](../src/shared/secretMask.js)（导出 `SECRET_MASK_ELLIPSIS`、`maskSecretPreview`、`isSecretMaskSentinel`、`computeSecretFingerprint`、`ADMIN_SECRET_FIELDS`）。

#### 5.1 首尾脱敏规则

- 空/非字符串 → `""`
- `len <= 8` → `"••••••"`
- `9 <= len <= 15` → `${s.slice(0, 2)}••••${s.slice(-2)}`
- `len >= 16` → 含 `http://` / `https://` 等短协议前缀时返回 `${scheme}••••${s.slice(-4)}`（如 `https://••••path`），其余返回 `${s.slice(0, 4)}••••${s.slice(-4)}`
- `isSecretMaskSentinel(val)` 同时识别旧哨兵 `"***configured***"` 与任何包含 `"••••"` 的首尾脱敏值。

<a id="secret-read-contract"></a>

#### 5.2 `get_settings` / REST / 写入哨兵防覆写

- `POST /admin/api`（`action: "get_settings"`）彻底禁发完整明文：
  - `cloudflare_token`、`turnstile_secret_key`、`tg_bot_token`、旧版 `notification_webhook_url` 和 `notification_webhook_headers`、`cf_dns_token`、`cf_waf_token`、`app_password` 均输出 `maskSecretPreview(v)`，并附 `settings.secret_configured: { <field>: boolean }`；
  - `settings.notification_channels` 所有敏感子字段均输出 `maskSecretPreview(v)`；
  - **彻底移除响应顶层明文 `api_secret` 字段**，改为下发 `api_secret_masked: maskSecretPreview(apiSecret)` 与 `api_secret_configured: boolean`（`Cache-Control: private, no-store`）。
- REST `GET /api/v1/settings` 与 MCP `cfsmx_get_settings` 默认同步首尾掩码，附 `api_secret_masked`、`api_secret_configured` 和 `settings.secret_configured`。只有 `full` 且显式指定 `include_secrets=true` 才可按需获取允许揭示的值。管理员密码哈希与 `jwt_secret` 始终不返回。管理端复制探针安装命令按第 5.3 节单次揭示。
- `save_settings`、`PATCH /api/v1/settings`、`saveSiteOptions` 遇到任意敏感字段命中 `isSecretMaskSentinel` 自动跳过覆写保留 D1 原值，仅显式传 `""` 才清空；`cf_token_check`、`d1_usage`、`ddns_test`、`turnstile_auto_setup`、`turnstile_inspect_widget`、`turnstile_disable_and_delete`、`cf_waf_*`、`send_test_notification` 均识别新旧哨兵并回退 D1 原值。

#### 5.3 按需拼装探针安装命令 `get_agent_install_command`

`POST /admin/api`（需管理员会话 `checkAuth`），响应强制 `Cache-Control: private, no-store`：

```json
{
  "action": "get_agent_install_command",
  "mode": "server",
  "serverId": "11111111-2222-4333-8444-555555555555",
  "os": "linux",
  "reveal": false,
  "useProxy": true,
  "proxyUrl": "https://proxy.example.com",
  "probeSource": "",
  "instanceName": "",
  "installMode": "current-user",
  "uninstall": false,
  "uninstallAll": false,
  "panelOrigin": "https://panel.example.com"
}
```

- `mode`: `"auto"`（自动发现）或 `"server"`（单机，需合法 UUID `serverId`）；
- `os`: `"linux"` | `"windows"` | `"docker"` | `"mac"`；
- `reveal: false`（默认预览）：密钥槽位替换为 `maskSecretPreview(apiSecret)`（`masked: true`），安全渲染在弹窗中；
- `reveal: true`（点击「复制完整命令」时按需单次拉取）：后端使用真实 `API_SECRET` 与最新 D1 上报域/路径/UA 拼装完整命令返回 `{ success: true, mode, os, masked: false, reportUrl, command }`，前端写入剪贴板后立即丢弃。

## Item 114 · 零 Worker 额度静态游客站（Cloudflare R2）

|模式|前置|边缘与写入|
|---|---|---|
|worker（旧实例默认）|公开站点，游客域与管理域、上报域、WAF 面板域互斥|沿用轻量路由与访客 API 白名单，无静态 Cron|
|static + r2|同一游客域校验，主 Token、Account、桶、目标 Zone 权限|先预览冲突，再切换路由与域名，根路径重写、缓存、静态 WAF|
|停用|关闭 enabled 停止定时更新|已发布对象仍存在，切回前先解绑，私有化前另行清理对象和缓存|

### 设置与能力

沿用 `save_settings` 和 REST 设置 PATCH。下表字段均带 `static_visitor_` 前缀，按字符串保存，全部排除在备份导入导出之外。游客域仍由 `visitor_only_hosts` 管理，最多 10 个 FQDN。启用要求 `is_public=true` 且 `mode=static`。

|后缀|默认值|约束|
|---|---|---|
|enabled|false|true / false|
|mode|worker|worker / static|
|r2_bucket|cfsmx-static-visitor|3 至 63 位小写字母、数字和连字符，首尾为字母或数字|
|r2_jurisdiction|空|空 / eu / us|
|push_interval_sec|120|60 / 120 / 300，首页推流秒数|
|refresh_sec|120|30 至 300，浏览器轮询间隔|
|edge_ttl_sec|60|10 至 300，快照边缘 TTL|
|history_enabled|true|true / false|
|history_cycle_min|15|10 / 15 / 30，目标全轮分钟数|
|last_config_hash|空|内部 SHA-256，实际随独立状态持久化，客户端不可写|

`cf_token_check` 原有六项决定 `allPassed`，`missingKeys` 另含脚本和两项 Access 的明确拒绝。附加项均为 `optional: true`，只读结果不保证写权限。使用 `staticR2Ready`、`staticR2MissingKeys`、`r2NotEnabled` 单独显示。未配置 Token 为 missing_token，缺少目标为 skipped，权限不足为 missing，未开 R2 为 not_enabled，其余为 ok 或 error。

|capabilities 键|requiredKey|目标|
|---|---|---|
|r2|workers_r2:edit|Account 的桶列表，单页 1 项|
|cache_rules|cache_settings:edit|目标 Zone 的 http_request_cache_settings|
|transform_rules|zone_transform_rules:edit|目标 Zone 的 http_request_transform|

权限模板实测 12/12（Zone 6、Account 6）。向导默认完整预填，可按已选功能缩减。三项扩展控制台名称为 Workers R2 Storage、Cache Settings (Cache Rules)、Zone Transform Rules，均为 Edit。旧键 workers_r2_storage 和 cache_rules 归一为 workers_r2 和 cache_settings。

### 操作契约

管理端 POST `/admin/api` 的 action 和参数同层，要求管理员或 full，响应为 `{success,...}`。REST 使用下表路径加 `/api/v1/static-visitor/` 前缀，status 允许 canRead，其他要求 canMutate。成功为 `{ok:true,data}`，失败为 `{ok:false,error:{code,message,...}}`。写动作记录操作者、动作及结果，不记录请求体和凭据。

|action|REST|请求和响应|
|---|---|---|
|static_visitor_status|GET status|返回 enabled、mode、bucket、hosts（逗号分隔）、buildHash、fileCount、status、monthlyWrites（实际公开节点）、baseline50Writes（50 台），两项估算均含 serverCount、shardCount、intervalMin、serversWrites、historyWrites、total、pct。按 30 天连续运行估算服务器和历史写入，不计手动同步与配置变更|
|static_visitor_provision|POST provision|可选 dryRun、bucket、jurisdiction（空串、eu、us）、hosts（数组或逗号串）、edgeTtlSec。省略时沿用配置，先传 dryRun=true 预检并核对 hosts、bucket、jurisdiction、createBucket、zones、changes。确认后传 false 迁移路由并保存模式|
|static_visitor_sync_assets|POST sync-assets|offset 从 0 开始，limit 默认 16 上限 20，剩余不超过 20 个文件时每批最多 16 个，给末批入口、清单、配置和首页预留 4 次 PUT。返回 done、nextOffset、total、uploaded、buildHash。下批传回 buildHash 和 nextOffset，整个过程保持相同 force，true 跳过远端比对|
|static_visitor_push_now|POST push|includeHistory 和 includeArchive 默认 true。每批至多 9 组分片，加首页和配置共至多 20 写。传 offset 续推至 nextOffset 为空。关闭历史时不推分片|
|static_visitor_rollback|POST rollback|先传 dryRun=true 预览。按已发布桶和管辖区解绑并清除静态规则。restoreWorkerMode 默认 false，仅解绑。传 true 优先恢复 Worker 自定义域与游客 WAF，缺少脚本权限时尝试代理 AAAA 和路由。若 recoveryIncomplete 为 true，核对 recoveryFailures 和 wafBackups 后再操作|

R2 使用主 Token 和 Account，跨 Zone 按域名分组。体检通过 missingVisitorZones 提醒授权范围。预检校验账户归属与免费 WAF 五条上限，changes 中的 detach_worker_domain 表示解绑本服务的自定义域名。只读 DNS 由平台清理，仅手动删除本项目精确路由及旧占位 AAAA。域名迁移后、写规则前逐区备份自定义与限流规则，返回 wafBackups 供下载。绑定失败时尝试恢复原绑定。模式与发布状态在 D1 同批提交，随后管理端全量同步并推送首份快照。旧 Worker 游客白名单会阻止快照，迁移时由静态白名单接管。其他用户规则保序，整表写前复读检查变更。常规 WAF 同步在 static 模式允许快照、封锁 API，拒绝创建 Worker 游客路由。根路径改写到首页。快照浏览器 TTL 为边缘值与 15 秒的较小值，首页边缘 60 秒、浏览器 30 秒，资源均为 86400 秒。外部 API 无跨区事务，中途失败应先重新预览并核对已写入的域名。缩减已绑定域名或换桶前先回退。


### 静态消费者

- 识别 meta `cfsmx-static-visitor=1` 和 `cfsmx-snapshot-base=/snapshot`。只读取同源快照，不启动登录、Turnstile、WebSocket 或动态 API。首页仅注入标题、图标和背景。最后一批同步写首页、snapshot/asset-manifest.json、配置和服务器列表。浏览器随后独立请求推送短期与长期分片。首页以服务器快照 generatedAt 计算在线状态和延迟窗口。
- `snapshot/config.json` 返回公开展示项、版本、站点标题、语言、主题偏好、三网面板数，以及 `{is_public:true,visitor_only:true,authorization:false,static_snapshot:true,static_refresh_sec:120,static_history_enabled:true,turnstile_enabled:false,turnstile_login_enabled:false,generatedAt}`。时间为 ISO 字符串，不计入配置哈希。Cron 配置不变时跳过上传，手动始终上传。
- `snapshot/servers.json` 返回 `{servers,stats,regionStats,sysConfig,latestReportUpdates:[],generatedAt,staticMode:true,pushIntervalSec,refreshSec,historyEnabled,historyShardSize:10,historyShardCount,historyCycleMin}`。最新内存样本已合并，ping 和 loss 沿用 20 点窗口。IP 仅为字符串 0 或 1。
- 列表保留 sort_order 升序，只有分片编号按公开节点 ID 升序，每 10 台一片，节点携带 historyShard。分片 `snapshot/history/s{shard}.json` 返回 `{shard,shardCount,shardSize:10,hours:24,generatedAt,servers:{id:points}}`。同片复用缓存，在本地裁剪时间窗。旧快照缺少分片号时读单机文件，404 安静等待，不回源。
- 每分钟按 Unix 分钟数取模，首页按推流周期发布。历史间隔取全轮分钟数除以片数向下取整，最少一分钟，片号取分钟数除以间隔向下取整后对片数取余。无公开节点不推历史。50 台默认 5 片，每 3 分钟一片，30 天首页 21,600 次加历史 14,400 次，共 36,000 次，占免费写入 3.6%。关闭历史为 2.2%，首页改 60 秒并保留历史为 5.8%。
- `static_visitor_status` 独立存储 lastPushAt、lastAssetSyncAt、lastBuildHash、lastHistorySlot、lastError、lastErrorCode、consecutiveErrors、publishedHosts、assetCount、serversCount、historyPushedCount。首次、手动、新错误、恢复或相隔 15 分钟才落盘，时间和错误计数是最近持久化采样。配置哈希变化时同步持久化。Cron 每分钟最多两次写入，配置变化撞期时优先配置及首页，该历史片等下一轮。无需 D1 游标。
- 关停、隐藏节点或关闭历史仅阻止后续发布，不清理既有对象。涉及撤销公开访问时先解绑，并清除历史对象与缓存。

### 错误处理

|错误码|处理|
|---|---|
|r2_not_enabled|显示 message 和 activationUrl，开通后复查|
|missing_credentials、token_missing_r2_permission、permission_denied、zone_unavailable、zone_account_mismatch|核对账号、主令牌、目标 Zone 和写入权限|
|static_not_provisioned|先预检并开通，再同步或推送|
|bucket_not_found|运行中的桶已缺失，重新预检建桶或回退|
|domain_disabled|检查 R2 桶和自定义域名是否已启用|
|rollback_required|更换桶或移除已发布域名前，先点击「回退到 Worker 实时渲染」解除绑定|
|worker_domain_conflict、worker_domain_permission_required|检查其他服务占用，或补充 Worker 脚本编辑权限|
|slots|合并或清理目标区域的 WAF 规则|
|route_conflict、dns_conflict、changed、partial_response、invalid_response|停止覆盖，人工核对归属或重新预览|
|no_visitor_hosts、visitor_host_self_lockout、visitor_host_conflict、visitor_host_requires_public、static_requires_public_mode、static_mode_active|修正域名、公开开关或模式|
|invalid_cursor、build_changed、asset_missing、asset_hash_mismatch|检查构建完整性并从首批重新同步|
|rate_limited、network_error、upstream_error、snapshot_failed、static_action_failed|退避后重试并检查最近状态，避免循环点击|

### 阶段 8 延迟归档

|入口|前置条件|行为|
|---|---|---|
|GET /api/history/archive|公开可见节点或已认证，游客域忽略凭证|仅查日表，30/90/365/1095/1825/3650 天，按日、ISO 周、半月、月聚合|
|整点任务|历史分区已分配|从最早日期回填，自动每批最多三天，手动最多七天并刷新当日。UTC 周日回填到周六后补轮换，按 rotatedAt 合并过渡窗口的双表样本。清短期历史不动十年日归档|
|静态发布|公开、静态模式、开启历史|按 ID 分片，列表保持后台顺序。50 台每日五片，30 天额外 150 写。关闭发布或裁剪不删除既有对象|
|维护接口 /api/v1/maintenance/latency-archive/|REST 状态需 read，维护需 full|GET status、POST run、POST prune 对应 latency_archive_status/run/prune。裁剪可保留 1、3、5、10 年，先 dryRun 预览。只读与演练不写动作审计|
|容量告警|与归档独立调度|按 UTC 日记录 lastCheckedAt，失败下个整点重试。500 MB 基线，70% 或归档 80 MB 或 30 万行预警，85% 高危。同级通知 24 小时冷却，恢复复位|

## Item 114 阶段 11 · 路由、安全和额度契约

本节覆盖上文旧版六项、九项体检和固定槽位行为。管理端向 `/admin/api` POST JSON，顶层传 `action` 和下表参数。安全动作要求管理员会话或 full 身份。REST 在下表路径前加 `/api/v1`，省略 action，成功取 `{ok:true,data}` 内的 data。新安全端点业务失败取 `error.code`，管理动作取 `success:false,error`。管理端旧动作可能 HTTP 200 携带业务错误。新校验失败用 422，未登录或权限不足为 401/403。先检查 HTTP 状态，再检查业务结果。

### 设置与依赖

用 `get_settings` 加载，通过 `save_settings` 的 settings 或 REST PATCH `/settings` 局部保存。开关为字符串。

| 键 | 默认值与依赖 |
|---|---|
| admin_waf_enabled、visitor_waf_enabled、agent_waf_enabled | 均 true，独立控制各侧规则。cf_waf_rate_limit_enabled 只覆盖启用的管理与 SSR 游客域 |
| visitor_host_mode、agent_host_mode | dedicated 或 follow_admin。缺键按对应域名非空推断 dedicated，否则 follow_admin。切回跟随清空独立域，跟随游客不允许 static，错误 dedicated_visitor_required |
| agent_report_hosts、agent_report_host | 多域逗号串与首项，默认空。双字段同时提交时以列表为准。老客户端回传相同首项保留备用域。保留原有 agent_report_path、agent_report_host_only、agent_allow_legacy_update 和 agent_report_host_block_web 迁移语义 |
| visitor_only_hosts、cf_waf_panel_hosts | 继续使用逗号列表。游客域要求公开。当前登录域、管理、独立游客与上报域互斥 |
| cf_access_enabled、cf_access_skip_password | 均 false。未同步取得 AUD 与团队域时不拦截。免密只对通过验签的管理 API 请求生效 |
| cf_access_emails | 空，逗号分隔，去重小写后最多 20 个有效邮箱。同步空列表返回 access_emails_required |
| cf_access_scope | admin_path 覆盖管理路径及其 API。whole_host 覆盖整个管理域，云端 destinations.overrides 和 Worker 都排除有效上报路径 |
| cf_access_team_domain | 空，可手填单标签团队域，后缀为 cloudflareaccess.com。同步自动读取组织 auth_domain，已填值优先 |
| cf_access_app_id、cf_access_aud | 空，后端托管，只能通过同步或删除更新。普通保存忽略这两键和 cf_token_check_cache |

Access 保护中的管理域配置须包含当前登录域。修改管理域、上报路径、邮箱或范围后重新同步云端。仅关本地开关不会删除云端应用。独立游客域和上报域先执行隔离。验签失败返回 403 和 `code=cf_access_required`。

### Access 免密复验与设置冲突

- 管理端免密会话可直接读取设置。写入 Access、WAF、域名绑定、静态发布、归档维护、手动防护、持久化体检，以及账号、Passkey、API Token、导入导出等高危操作须复验。支持演练的安全动作传布尔 `dryRun:true` 免复验。导入导出不适用此豁免。
- `save_settings` 包含用户名、密码或 JWT 密钥，或实际更改 Cloudflare 主令牌、DNS/WAF 令牌及 Access 配置时须复验。未变化值和掩码保留原值。收到 HTTP 403 `{"success":false,"error":"password_verification_required"}` 时，将本次管理员密码放在原请求顶层 `verify_admin_password` 后重试，禁止缓存或写日志。
- 无本地应用 ID 时，按账户、托管名称及完整保护路径集合有界查重。云端写入后 D1 保存失败返回 `partialSuccess:true`、`retryable:true`、`appId` 和 `aud`。核对保护目标后按相同配置重试。多条匹配或分页不完整时停止写入。
- 已发布 R2 绑定时，普通保存不得换桶、改管辖区、移除已发布域、切回 Worker 或跟随管理域。可增域或暂停推送。管理端与 REST 设置接口返回 HTTP 409 `rollback_required` 时先回退绑定。HTTP 409 `settings_conflict` 表示并发冲突，请刷新并核对差异。管理端读 `error`，REST 读 `error.code`。静态开通动作本身的 `rollback_required` 在 REST 为 422。

### 便携备份与代码导入

便携 JSON 按[导入导出字段清单](../src/utils/settings.js)保留 `tg_bot_token`、`notification_webhook_url` 和 `notification_webhook_headers`。文件可能含 Telegram Token、SMTP 密码和 Webhook 鉴权信息，请加密保存，勿公开分享。Cloudflare 令牌、App 访问口令和多渠道数组不随文件迁移。

管理端 `import_servers` 和 REST `POST /api/v1/backup/import` 默认保留原有 `custom_head` 和 `custom_script`。仅对已确认可信的来源显式传入顶层布尔 `includeCustomCode:true`。检查管理端 `settings.ignoredFields` 或 REST `data.settings_imported.ignoredFields`。

### 操作与 REST 映射

| Action | REST | 输入与主要返回 |
|---|---|---|
| cf_token_check | POST /cloudflare/token-check | 兼容原 Token、账号、Zone 草稿。persist=true 保存体检缓存。返回 capabilities、missingKeys、allPassed、allTwelvePassed 和下述发现字段 |
| cf_worker_domain_bind | POST /cloudflare/worker-domains | side 为 admin、visitor 或 agent，hosts 为非空数组，可传 script、dryRun。返回 service、dashboardUrl、results[]，每项含 host、status=existing、planned 或 bound，失败看 error 与 missingPermissions |
| cf_access_status | GET /cloudflare/access/status | 返回 enabled、scope、appId、aud、teamDomain、emails、emailCount、skipPassword、zeroTrustActivated |
| cf_access_sync | POST /cloudflare/access/sync | 使用已保存配置。dryRun=true 预览 destinations、emailCount、teamDomain。执行返回 appId、aud、teamDomain 并启用。zero_trust_not_activated 附 signupUrl 和免费说明 |
| cf_access_remove | POST /cloudflare/access/remove | 可传 dryRun。执行按托管 ID 删除，404 视为已清理，清除 appId、aud 并关闭 |
| cf_waf_preview | POST /cloudflare/waf/preview | 可传 customRulesOverride。返回 rules、custom.diff、rate.diff、slotStatus、mergedRules、compressionApplied，超限附 aiMergePrompt |
| cf_waf_apply | POST /cloudflare/waf/apply | 同预览，全量替换必须另传 confirmFullOverride=true。返回 written、backup、visitorZones、warnings。旧管理别名 cf_waf_sync |
| cf_waf_remove | POST /cloudflare/waf/remove | 移除项目常规规则，保留非托管规则与静态白名单。旧管理别名 cf_waf_rollback |
| cf_waf_backup_list | GET /cloudflare/waf/backups | 可传 zoneId 查询参数。backups[] 包含 id、createdAt、zoneId、zoneName、actor、action、summary、counts.custom 和 counts.rate。每 Zone 最近 10 份，全区列表最多 100 份 |
| cf_waf_backup_download | POST /cloudflare/waf/backups/download | 数值 backupId，返回 backup |
| cf_waf_restore | POST /cloudflare/waf/restore | backupId 或 backupJson 二选一，后者可为 snapshot、backup 对象或对应 JSON 文本。先传 dryRun=true 核对全量 Diff，执行时去掉 dryRun，返回写前 backup |
| d1_usage | GET 或 POST /usage | POST 可覆盖 cloudflare_token、cloudflare_account_id。返回 usage，见下文 |

体检 capabilities 的键为 zones、dns、waf、workers_routes、cache_rules、transform_rules、analytics、turnstile、r2、workersScripts、access、accessOrg。应用管理 access:edit 只查 access/apps，组织域读取 access_acct:read 只查 access/organizations。组织返回 403 不影响应用状态。只读探测不会验证写权限。allPassed 与 allSixPassed 表示基础六项，allNinePassed 加静态站三项，allElevenPassed 再加脚本与应用，allTwelvePassed 包含组织域读取。持久化缓存与响应同含 discoveredWorkerService、attachedWorkerDomains（域名字符串数组）、zeroTrustActivated（未知为 null）和 accessTeamDomain。绑定使用显式 script、同账号缓存服务名、cf-server-monitor 的优先级。遇 missing_permission、missing_token、domain_conflict 时按 results 逐域核对，不自动接管冲突记录。[组织端点](https://developers.cloudflare.com/api/zero-trust/organization/)单独要求组织读取能力，只有应用编辑权限时可手填团队域再同步。

### 规则与备份

rules.custom 与 rules.rate 为分侧草稿，包含 side、charCount、maxChars。静态模式另取 staticRules 中的 Transform 和三条 Cache，部署仍由静态站流程负责。slotStatus 返回 used、limit、preservedCount、cfsmxCount、overflow、compressed。普通模式先保留外部规则，超过 5 条时把项目 block 合并为 cfsmx_merged_block_guard，表达式顶层再限定域名。超出槽位或 4096 字符禁止执行。限流槽位被占时保留原规则。

customRulesOverride 直接传 1–5 项 JSON 数组，ref 为 1–128 位英数字、下划线或连字符且唯一，description 非空且不超过 500 字符，expression 非空且最多 4096 字符，无换行及控制字符。action 允许 block、managed_challenge、js_challenge、challenge、skip、log。错误 invalid_override 附 details。fullZoneOverride=true 表示当前主 Zone 的整组 custom 被替换，必须核对 before/after 和外部域名保护，后端结构校验不能证明表达式等价。缺确认返回 confirm_full_override_required。AI 提示词可能含域名、路径及外部规则，禁止自动外发。

写入前从线上读取 custom 与 rate 全量快照，持久化后逐阶段复读，版本变化返回 changed。备份失败则停止。backup 为 {id,createdAt,zoneId,zoneName,filename,snapshot}，时间为毫秒，snapshot 含 createdAt、zoneId、zoneName、custom、rate。前端应按 filename 下载 snapshot，跨 Zone 还要分别处理 visitorZones[].backup。部分写入失败也检查 backup、written 和 warnings。cf_waf_backups 独立于历史清理。cf_security_events 只追加高危动作开始和结果，禁止更新、删除。云端写入与 D1 无跨服务原子事务，失败后先重读再重试。

### 用量与估算

usage 保留 today、yesterday 和 routeSamples，增加 workers、workersProject（requests、subrequests、errors，项目另有 scriptName）、r2（本月 classA、classB、最新 storageBytes、objectCount、bucket、limits）、d1Storage、actualServerCount、publicServerCount、dailyReports、estimated、anomalies。按 UTC 单次 GraphQL 获取。[R2 指标](https://developers.cloudflare.com/r2/platform/metrics-analytics/)按桶取最新记录，存储合计 payloadSize 和 metadataSize。[操作分类](https://developers.cloudflare.com/r2/pricing/)排除免费删除操作。

estimateQuota(settings, actualServerCount, publicServerCount) 使用真实节点数，服务端按每台 report_interval 加总日心跳，缺省 60 秒。每次按一次 Workers 请求、两次行读取（含每日归档区间分摊）、两次行写入、一次 DO 请求和 10ms × 0.125GB 估算。静态模式按公开台数和推送周期计入首页与历史分片，月按 30 天。D1 十年增量按每台每天 384 字节估算。实际负载受连接方式、访客量和其他项目影响。

estimated 与 limits 使用 workersRequests、rowsRead、rowsWritten、d1Bytes、durableObjectsRequests、durableObjectsDuration、classA。detectQuotaAnomalies 返回 {key,used,expected,limit,ratio,level,reason} 数组，超过预估两倍且过噪声底线或达到限额 70% 告警，85% 为 critical。Workers 偏差优先看当前脚本，D1、DO 和 R2 操作使用账号口径，D1 容量使用当前数据库。
