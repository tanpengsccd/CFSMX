<div align="center">
<h1>CFSMX</h1>

<strong>基于 Cloudflare All-in-One 免费栈的零维护服务器监控面板</strong>

<p><a href="README.md">简体中文</a> · <a href="README_EN.md">English</a></p>
<p>基于 <a href="https://github.com/huilang-me/CF-Server-Monitor">huilang-me/CF-Server-Monitor</a> 改造，感谢原作者提供监控与探针基础。</p>

<img alt="Workers and Docker" src="https://img.shields.io/badge/Workers-Docker-047857?style=flat-square">
<img alt="OpenAPI 3.1 and MCP" src="https://img.shields.io/badge/OpenAPI_3.1-MCP-0369A1?style=flat-square">
<img alt="MIT" src="https://img.shields.io/badge/License-MIT-475569?style=flat-square">

<p><a href="docs/DEPLOY.md">部署</a> · <a href="docs/ARCHITECTURE.md">架构</a> · <a href="docs/AI-MCP.md">AI 与桌面接入</a></p>
</div>

<img width="100%" src="docs/screenshots/hero-dashboard-split.png" alt="32 台节点按带宽排序，右侧显示三网延迟与丢包率">

<p align="center"><sub>14 个地区 · 32 台模拟节点 · 左暗右亮</sub></p>

## 一块看板，六件事

- **查瓶颈**　按实时带宽、网络延迟或丢包率排序，对照 CPU、内存和磁盘定位异常。
- **公开状态**　R2 静态游客站每次访问消耗 0 次 Worker 请求，D1 可按日归档十年延迟数据。
- **管入口**　分开管理、游客和上报域，配置 Zero Trust，写入 WAF 规则前自动备份。
- **看额度**　虚线标出配置预估值，绿色实线显示正常范围内的实查用量。
- **收告警**　11 种渠道并行投递，IP 变化时可自动同步 DDNS。
- **接工具**　通过 OpenAPI 3.1、MCP 或 [uTools 插件](https://github.com/tanpengsccd/cfsm-utools-plugin) 查询节点。

## 功能预览

### Cloudflare 路由与防护

沿拓扑查看三条访问路径，核对当前路径依赖和全部 12 项授权。

<img width="100%" src="docs/screenshots/feature-cloudflare-routing-split.png" alt="Cloudflare · Zero Trust · R2 · 12/12">

### API 与 MCP 接入

复制 Claude、Codex 或 Cursor 所需的连接地址，按客户端签发只读或读写令牌。

<img width="100%" src="docs/screenshots/feature-mcp-ops-split.png" alt="REST API v1 · MCP · OpenAPI 3.1 · uTools">

### 移动端体验

<table>
<tr>
<td width="33%" align="center"><img width="100%" src="docs/screenshots/mobile-dashboard-dark.png" alt="Dashboard"><br>三网状态</td>
<td width="34%" align="center"><img width="100%" src="docs/screenshots/mobile-sort-light.png" alt="Sort"><br>筛选与排序</td>
<td width="33%" align="center"><img width="100%" src="docs/screenshots/mobile-admin-quota-dark.png" alt="Quota"><br>额度预估与实查</td>
</tr>
</table>

## 15 秒看懂架构

```mermaid
flowchart LR
  V[游客] -->|零 Worker 请求| R[CDN + R2 静态站]
  A[管理员] --> Z[Zero Trust / WAF] --> W[Worker]
  P[探针] --> H[独立上报域] --> W
  W --> B[Durable Objects] --> D[(D1 按日归档)]
  W -.定时发布.-> R
```

- **部署**　控制端运行在你的 Cloudflare 账号，也可用 Docker 自托管。
- **数据**　游客直读公开快照，定时发布仍消耗写入额度。
- **上报**　探针主动外连，无须开放入站端口，也不提供远控。
- **隔离**　管理凭据只用于管理域，详见[访问边界与数据流](docs/ARCHITECTURE.md)。

## 30 秒极速上手

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tanpengsccd/CFSMX)

1. 点击部署，按提示创建资源，将强随机值保存为 Worker 密钥 `API_SECRET`。
2. 在[管理入口](https://panel.example.com/admin)换用自己的域名，以 `admin` 和初始密钥登录并改密。
3. 添加节点，在目标机器执行后台生成的探针安装命令，确认节点上线。

**Docker**　按[示例](.env.example)在 [Compose](docker-compose.yml) 旁创建 .env，设置 `API_SECRET`，执行 `docker compose up -d`，再从第 2 步继续。

<details>
<summary>可选配置与快捷键</summary>

- 按 ⌘K / Ctrl+K 搜索后台设置。
- 跨域时设置 `CORS_ALLOWED_ORIGINS`，接入客户端时优先签发可撤销的只读令牌。

</details>

## 使用指南

| 指南 | 内容 |
| --- | --- |
| [部署](docs/DEPLOY.md) | Workers、Docker、探针与 R2 开通 |
| [架构](docs/ARCHITECTURE.md) | 跨 Zone 托管、延迟归档与安全边界 |
| [AI / MCP](docs/AI-MCP.md) | OAuth、REST 与 uTools 授权 |

> [!WARNING]
> 截图使用内置 Emerald Light。第三方主题可能缺少新版排序与静态站支持，升级前请核对[主题接口](theme-develop.md)。

[MIT 许可](LICENSE) · 感谢 [cfsm-agent](https://github.com/huilang-me/cfsm-agent) 与上游社区。
