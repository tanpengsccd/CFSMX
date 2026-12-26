# CFSMX 工程约定

## 最高优先级 · Cloudflare All-in-One 轻资产架构

新功能调研、选型和设计必须先评估 Workers、D1、Durable Objects、Static Assets、R2、Zone Rulesets、Turnstile、DDNS 的原生闭环。降低部署与理解成本，免额外服务器运维。禁止要求用户另挂 VPS 定时同步静态资源或维护多套异构基础设施。资源与配额统一以 **50 台服务器监控** 为默认基准。

## 工程红线

- 冻结 wrangler.toml，仅保留 DB、METRICS_BROADCASTER、ASSETS 三绑定，确保一键部署。
- 冻结 Tier 3B 探针协议与 Passkey 兼容性。
- 提交前扫描全部新增行及构建产物。公开示例只用 RFC 示例域、文档地址和占位符，禁止真实身份、私域、账号及密钥。
- 管理端采用单轴导航和大容器依赖锁。表单说明常驻灰色内联，至少 12px，禁用问号悬浮提示。已保存密钥只显示首尾掩码，不提供明文查看按钮。
- 新功能与修复先推 beta 实测，确认放行后再合入 main。

## A · Cloudflare All-in-One 与需求驱动权限

先自由选配业务，再实时推导最小权限。缺少 Token 或权限仅影响需要授权的云端调用，严禁锁死功能开关。冻结 [部署配置](wrangler.toml)、[同步工作流](.github/workflows/sync.yml)、[节点列表](src/frontend/components/NodeList.vue) 与 [悬浮提示](src/frontend/components/ui/HoverTooltip.vue)。保留 Item 117 的 D1 零全表扫描门禁，提交前跑双构建、test:all、Wrangler dry-run 及增量脱敏扫描。

## B · Token 真机验收

每次修改 permissionGroupKeys 必须在已登录的[控制台](https://dash.cloudflare.com/profile/api-tokens)打开生成链接，点「继续以显示摘要（Continue to summary）」逐项核对展开的完整名称。禁止凭文档或「还有 N 项」判断。每个 [capability](src/services/cfTokenCheck.js) 的探测端点须与 requiredKey 一一对应，禁止跨权限合并 denied。应用只查 access/apps，组织只查 access/organizations。

2026-12-23 真机摘要记录，12/12。

| 范围 | 权限键 | 摘要权限名 | 用途 |
| --- | --- | --- | --- |
| 所有区域 | zone:read | 区域 · 读取 | 区域识别 |
| 所有区域 | dns:edit | DNS · 编辑 | DNS 与 DDNS |
| 所有区域 | zone_waf:edit | 区域 WAF · 编辑 | 防火墙与限速 |
| 所有区域 | workers_routes:edit | Worker 路由 · 编辑 | 边缘路由 |
| 所有区域 | cache_settings:edit | 缓存规则 · 编辑 | 静态缓存 |
| 所有区域 | zone_transform_rules:edit | 转换规则 · 编辑 | 路径重写 |
| 所有帐户 | account_analytics:read | 帐户分析 · 读取 | Workers、D1 与 R2 用量 |
| 所有帐户 | challenge_widgets:edit | Turnstile · 编辑 | 人机验证 |
| 所有帐户 | workers_r2:edit | Workers R2 存储 · 编辑 | 快照推送 |
| 所有帐户 | workers_scripts:edit | Worker 脚本 · 编辑 | 自定义域名绑定 |
| 所有帐户 | access:edit | 访问：应用和策略 · 编辑 | 应用和邮箱策略 |
| 所有帐户 | access_acct:read | 访问：组织、标识提供程序和组 · 读取 | 自动识别团队域名，允许手填 |

## C · Stitch 组件治理

所有被下游功能依赖或承载多子项的大容器必须支持平滑折叠（[CollapsibleSection.vue](src/frontend/components/admin/CollapsibleSection.vue) + `inert`），且折叠态下支持通过 `reveal-setting` 冒泡逐层自动展开跳转。

[CFSM Emerald Light Gen-2](https://stitch.google.com/projects/12759568053391743449) 与全局 `Verdant Core`（`assets/4131425679880826882`）是唯一设计源，遵循 [.stitch/DESIGN.md](.stitch/DESIGN.md)（v1.3.0）。复用 Switch、StitchCheckbox、SegmentedControl、SelectMenu、CollapsibleSection、DependencyChips、SecretField、DdnsDomainTagInput、DangerConfirmModal、BottomStack、StorageMeter。禁止在共享原语之外手写裸 `<select>`、checkbox、radio，禁止裸 details 和无样式纯文本状态列表。由[静态测试](test/hardening-stitch-ui-governance.test.js)与[全仓 QA 门禁](test/hardening-qa-systemic-gates.test.js)拦截。

- 全站 UI 图标仅用 [Tabler SVG 离线分包](scripts/local-icons.js)。折叠按钮用 `aria-expanded` 和直接子元素 `tabler:chevron-down` + `.cf-chevron`。禁用裸折叠符、emoji 图标与原生 `<progress>`。进度条保留可读名称、角色和数值范围。
- [浮动拓扑](src/frontend/components/admin/CloudflareArchitectureDiagram.vue)距顶栏 8px，`data-stuck` 吸顶态须有浅色双层投影和深色高阶表面、亮边环与强暗投影。验收须看浅深主题滚动叠压截图，核对展开、收起与跳转。
- 操作按钮和状态胶囊分离，桌面标准次按钮 36px，移动或粗指针热区至少 44px。保存栏上投影，宽度和内边距跟随所在页。

## D · 新手文案与验收

面向首次使用 Cloudflare 的程序员，解释用途、填法、示例和风险。字段下方常驻至少 12px 灰色说明，管理端禁用问号悬浮提示。改动默认先推 origin/beta 验收，未经放行严禁推 main。
