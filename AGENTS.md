# CFSMX 工程约定

## 最高优先级 · Cloudflare All-in-One 轻资产架构

新功能调研、选型和设计必须先评估 Workers、D1、Durable Objects、Static Assets、R2、Zone Rulesets、Turnstile、DDNS 的原生闭环。降低部署与理解成本，免额外服务器运维。禁止要求用户另挂 VPS 定时同步静态资源或维护多套异构基础设施。资源与配额统一以 **50 台服务器监控** 为默认基准。

## 工程红线

- 冻结 wrangler.toml，仅保留 DB、METRICS_BROADCASTER、ASSETS 三绑定，确保一键部署。
- 冻结 Tier 3B 探针协议与 Passkey 兼容性。
- 提交前扫描全部新增行及构建产物。公开示例只用 RFC 示例域、文档地址和占位符，禁止真实身份、私域、账号及密钥。
- 管理端采用单轴导航和大容器依赖锁。表单说明常驻灰色内联，至少 12px，禁用问号悬浮提示。已保存密钥只显示首尾掩码，不提供明文查看按钮。
- 新功能与修复先推 beta 实测，确认放行后再合入 main。
