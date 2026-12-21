<div align="center">
<h1>CFSMX</h1>
<strong>面向 Cloudflare 免费额度的自托管 VPS 监控面板</strong><br>
自托管 CF 边缘防护盾 · 零手填 DDNS / Turnstile · AI MCP（22 工具）· uTools 桌面快捷插件

<p>感谢上游 <a href="https://github.com/huilang-me/CF-Server-Monitor">huilang-me/CF-Server-Monitor</a>。CFSMX 在此基础上重构了内置前端与边缘防护，接入 AI 和桌面工具。</p>

<a href="docs/DEPLOY.md"><img alt="CF Workers / Docker" src="https://img.shields.io/badge/CF_Workers-Docker-059669?style=flat-square"></a>
<img alt="内置 Emerald Light" src="https://img.shields.io/badge/Built_in-Emerald_Light-047857?style=flat-square">
<a href="docs/ARCHITECTURE.md"><img alt="自托管 CF 盾与三域隔离" src="https://img.shields.io/badge/CF_Shield-3_Hosts-0F766E?style=flat-square"></a>
<a href="docs/AI-MCP.md"><img alt="MCP 22 Tools + OAuth 2.1" src="https://img.shields.io/badge/MCP_22_Tools-OAuth_2.1-0E7490?style=flat-square"></a>
<a href="API.md"><img alt="REST API v1 · 29 Endpoints" src="https://img.shields.io/badge/REST_v1-29_Endpoints-0369A1?style=flat-square"></a>
<a href="https://github.com/tanpengsccd/cfsm-utools-plugin"><img alt="uTools 插件" src="https://img.shields.io/badge/uTools-Plugin-047857?style=flat-square"></a>

<p><a href="README-en.md">English</a> · <a href="docs/DEPLOY.md">部署指南</a> · <a href="docs/ARCHITECTURE.md">架构图解</a> · <a href="docs/AI-MCP.md">AI / MCP</a> · <a href="https://github.com/tanpengsccd/cfsm-utools-plugin">uTools 插件</a></p>

<img width="100%" src="docs/screenshots/hero-split-monitor.png" alt="10 台全球节点的资源、计费流量与三网延迟">
<sub>全新内置 Emerald Light · 左暗右亮 · 100% 脱敏演示数据 · 设置页为便于对照采用双栏排版</sub>
</div>

> [!NOTE]
> 独立 Emerald Light 已并入本仓，旧主题地址自动回落内置版。默认配置完整兼容旧版 `cfsm` 协议和在线探针。第三方皮肤可能需要自行 [Fork 适配](theme-develop.md)。

## 核心功能

- **自托管 CF 盾与三域隔离**。管理、游客、上报分域。游客域对后台与管理 API 返回 404，隐藏上报域支持高熵路径。Edge WAF 可预览、合并规则，按 IP 每 10 秒限流。流量突增时 Surge Shield 自动切换游客静态快照。
- **一个用户级 Token 接通 Cloudflare**。向导预填 6 项权限，自动发现 Account ID 和 Zone，D1 缓存校验结果。无凭据时锁定依赖项。顶栏开关控制 DDNS 自动同步和 Turnstile，可同步纳入游客域，支持 11 种渠道并发告警。
- **AI 直连与自动化**。Streamable HTTP MCP 提供 22 个 `cfsmx_*` 工具，支持 OAuth 2.1。REST API v1 提供 29 个端点及 OpenAPI 3.1 规范。令牌分只读与读写，密钥默认首尾脱敏，探针命令按需生成。
- **官方 [uTools 插件](https://github.com/tanpengsccd/cfsm-utools-plugin)**。macOS、Windows、Linux 上的 uTools v7/v8 主框输入 `vps` 或 `sm` 即搜，支持预填只读或读写授权、一键 SSH、单机 DDNS 同步和 10 秒撤回删除。

<table>
<tr>
<td width="50%" align="center"><img width="100%" src="docs/screenshots/feature-cf-shield-ddns-split.png" alt="主令牌校验与 Cloudflare 集成能力"><br><sub>自托管 CF 盾 · 零手填 DDNS / Turnstile · 首尾真脱敏</sub></td>
<td width="50%" align="center"><img width="100%" src="docs/screenshots/feature-mcp-utools-split.png" alt="API 端点与两种授权令牌"><br><sub>MCP 22 工具 · OAuth 2.1 · uTools 快捷令牌对接 · <a href="https://panel.example.com/api/v1/openapi.json">OpenAPI 正确地址</a></sub></td>
</tr>
</table>

## 15 秒看懂工作原理

```mermaid
flowchart LR
  A[VPS 探针] -->|主动上报| I[隐藏上报域] --> W[Worker]
  V[游客] --> P[游客域 · Edge WAF] --> S[Surge Shield] --> W
  M[管理员 · AI · uTools] --> H["管理域 · MCP / REST v1"] --> W
  W --> D[("D1 / DO")]
```

- **部署在哪？** 用自己的 Cloudflare 账号即可，也可在 VPS / NAS 上用 Docker 运行同一份 Worker。
- **数据去哪？** 直接到你的实例，存入 D1 或本地数据卷，无作者中转。
- **怎样省额度？** 探针主动发 HTTPS，无需开放入站端口。看板按需启用 WSS，空闲时降频。
- **谁能操作？** 游客只能看公开数据，探针无远控通道，运维令牌不能改管理员密码。[查看完整架构与安全模型 →](docs/ARCHITECTURE.md)

## 30 秒极速上手

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tanpengsccd/CFSMX) 在 Worker 中设置强随机密钥 `API_SECRET`。<br>
**Docker** 在 [Compose](docker-compose.yml) 同目录按 [示例](.env.example) 创建 .env，填入 `API_SECRET` 后执行 `docker compose up -d`。<br>
打开 [管理页](https://panel.example.com/admin#/admin)（示例域名请替换），用 `admin` 和初始密钥登录，改密后添加节点并复制探针命令。

<details>
<summary>关键环境变量</summary>

| 变量 | 用途 |
| --- | --- |
| `API_SECRET` | 必填，探针密钥与后台初始密码 |
| `MCP_API_KEY` | 可选，读写兜底密钥，优先签发可吊销令牌 |
| `CORS_ALLOWED_ORIGINS` | 可选，跨域来源白名单，逗号分隔 |

[全部变量与升级说明](docs/DEPLOY.md)
</details>

<details>
<summary>AI 客户端与 uTools 三步直连</summary>

1. 在 ChatGPT、Claude、Cursor、Codex 或 Antigravity 的远程 MCP 配置中填入 [https://panel.example.com/mcp](https://panel.example.com/mcp)。
2. 支持 OAuth 2.1 的客户端按提示授权，其余使用只读 Bearer Token。[OpenAPI 规范](https://panel.example.com/api/v1/openapi.json) 的地址须包含 v1。
3. 在 [uTools 插件](https://github.com/tanpengsccd/cfsm-utools-plugin) 填管理域，用 [快捷授权（action=create_token）](https://panel.example.com/admin#/admin?tab=api_tokens&action=create_token) 预填令牌，核对权限后签发。

</details>

<details>
<summary>本地构建与测试</summary>

```sh
npm ci && npm run build
npm run test:all
npx wrangler deploy --dry-run
```

</details>

| [部署与备份](docs/DEPLOY.md) | [安全架构](docs/ARCHITECTURE.md) | [AI / MCP](docs/AI-MCP.md) | [API 手册](API.md) | [主题开发](theme-develop.md) | [uTools](https://github.com/tanpengsccd/cfsm-utools-plugin) |
| --- | --- | --- | --- | --- | --- |

感谢 [cfsm-agent](https://github.com/huilang-me/cfsm-agent)、Vue 3、Vite、Tailwind CSS、ECharts、vue-echarts 与 Cloudflare Workers 社区。采用 [MIT 许可](LICENSE)。
