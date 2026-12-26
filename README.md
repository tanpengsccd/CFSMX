<div align="center">
<h1>CFSMX</h1>

<strong>Cloudflare 原生免费栈服务器探针 · 可托管静态游客页打不死 · 内置 DDNS · 游客 14 项真裁剪 · 原生 MCP 管理</strong>

<p><a href="README.md">简体中文</a> · <a href="README_EN.md">English</a></p>
<p>基于 <a href="https://github.com/huilang-me/CF-Server-Monitor">huilang-me/CF-Server-Monitor</a> 演进改造，感谢原作者提供监控与探针基础。</p>

<img alt="Workers R2 D1" src="https://img.shields.io/badge/Cloudflare-Workers_%C2%B7_R2_%C2%B7_D1-047857?style=flat-square">
<img alt="DDNS and Zero Trust" src="https://img.shields.io/badge/DDNS-Zero_Trust-0F766E?style=flat-square">
<img alt="OpenAPI 3.1 and MCP" src="https://img.shields.io/badge/OpenAPI_3.1-MCP_22_Tools-0369A1?style=flat-square">
<img alt="MIT-NC" src="https://img.shields.io/badge/License-MIT--NC-475569?style=flat-square">

<p><a href="docs/DEPLOY.md">部署指南</a> · <a href="docs/ARCHITECTURE.md">架构原理</a> · <a href="docs/AI-MCP.md">AI 与 MCP 接入</a></p>
</div>

<img width="100%" src="docs/screenshots/hero-dashboard-split.png" alt="CFSMX 桌面监控看板左暗右亮双主题实景，展示 10 台脱敏演示节点、状态与地区分割筛选、流量周期预估与三网延迟">

<p align="center"><sub>9 个地区 · 10 台脱敏演示节点 · 左暗右亮（内置 Emerald Light）</sub></p>

## 核心能力

### 0. 🛡️ 可 Cloudflare 托管的静态探针页（安全 · 打不死）

将公开游客页一键发布到独立的 **R2 + Cloudflare CDN 静态游客域**（如 `status.example.com`）：

- **零计算抗刷打不死**：游客访问直走 Cloudflare 边缘缓存与 R2 静态快照，**0 次 Worker 请求、0 次 D1 读取**，面对 CC、刷量或 DDoS 不爆免费额度。
- **物理隔离隐身**：游客域仅提供公开快照，后台入口、管理 API 与数据库物理隔离在独立管理域（可叠加 Cloudflare Access Zero Trust + Edge WAF + Turnstile），默认安全不暴露。

### 1. 🌐 内置 Cloudflare DDNS

依托已有探针心跳自动感知每台机器的公网 **IPv4 / IPv6** 变化，直连 Cloudflare DNS 增量刷新 `A` / `AAAA` 解析，支持单机多域名与跨 Zone 同步，无需额外安装脚本即可把监控探针变成 DDNS 引擎。

<details>
<summary>查看节点 DDNS 配置实景图（A / AAAA 双栈自动同步）</summary>

<img width="100%" src="docs/screenshots/ddns-manage.png" alt="节点 Cloudflare DDNS 配置弹窗实景，展示 IPv4/IPv6 双栈自动识别与 jp.example.com 同步状态">

</details>

### 2. 🗺️ Cloudflare 全栈托管全体拓扑

管理后台内置交互式三侧托管拓扑，直观呈现 **管理员 / R2 静态游客 / VPS 探针** 三条隔离路径、Edge WAF、Zero Trust、Turnstile、Surge Shield、R2 定时快照推送及 12/12 最小权限体检状态。

<img width="100%" src="docs/screenshots/cf-hosting-topology.png" alt="CFSMX Cloudflare 全栈托管全体拓扑实景图，展示管理域、R2 静态游客域、独立探针上报域及 12/12 权限就绪状态">

#### 15 秒看懂架构

```mermaid
flowchart LR
  V[游客] -->|0 次 Worker 请求| R[CDN + R2 静态站]
  A[管理员] --> Z[Edge WAF / Zero Trust] --> W[CFSMX Worker]
  P[探针] --> H[独立上报域] --> W
  W --> B[Durable Objects] --> D[(D1 按日归档)]
  W -.120s 快照推送.-> R
  W -.IP 变更增量刷新.-> N[Cloudflare DNS / DDNS]
```

- **部署在哪里**：控制端直接托管在你自己的 Cloudflare 账号免费栈（也支持 Docker 自托管），无需另买中控机。
- **流量经过谁**：数据全程直连你自己的 Cloudflare 账号，不经过作者或任何第三方中转服务器。
- **探针怎么发**：默认采用自研 Rust 跨平台探针 [`cfsmx-agent`](https://github.com/tanpengsccd/cfsmx-agent)（单向主动外连、本地离线缓冲、分级限速补传与多源加速回退，同时兼容旧 Go 探针），无需开放入站端口；无人浏览时自动节能护航免费额度。
- **如何做隔离**：无远控通道、管理/游客/上报三域分流、私有台账独立侧挂表，详见[架构与安全边界](docs/ARCHITECTURE.md)。

### 3. 👁️ 游客模式 14 项可隐藏选择项（防 F12 抓包）

默认日常监控页零视觉干扰；工具栏一键点击 **「游客显隐配置」** 进入就地编辑态，可直接在表头、KPI 卡片或 14 项平铺浮层中按需勾选对游客隐藏的指标（CPU 型号/核数、流量配额、实时带宽、CPU/内存/磁盘/GPU、三网延迟、地区国旗、连接数、续费价格、到期时间、标签、系统信息）：

- **四出口后端真裁剪**：不是前端 CSS 遮盖，而是在 Worker HTTP、历史曲线、Durable Objects WebSocket 广播与 R2 静态快照同步 4 条出口真实剥离字段，F12 抓包零泄露。
- **合并格智能半保留 + 所见即所得**：单独隐藏流量累计时仍完整保留实时带宽速率；一键切换 **「游客视角」** 即刻验真最终效果。

<img width="100%" src="docs/screenshots/guest-visibility-inline.png" alt="游客模式 14 项可隐藏选择项就地配置实景图，展示 280px 平铺浮层、表头与 KPI 小眼睛标注及速率合并格智能半保留">

### 4. 🤖 原生 MCP AI 管理

Worker 原生内置 **Streamable HTTP MCP（`/mcp`，22 个工具 + OAuth 2.1）** 与标准 **OpenAPI 3.1 / REST API v1**，可直接在 Claude、Cursor、Antigravity 或 [uTools 插件](https://github.com/tanpengsccd/cfsm-utools-plugin) 中查询节点状态、监控历史、DDNS、Cloudflare 用量与审计日志，并按客户端签发可撤销的只读或读写令牌（详见 [AI 与 MCP 接入指南](docs/AI-MCP.md)）。

<details>
<summary>展开 MCP 客户端 JSON 配置与管理台实景图</summary>

```json
{
  "mcpServers": {
    "cfsmx": {
      "url": "https://panel.example.com/mcp",
      "headers": {
        "Authorization": "Bearer cfsm_demo_token_placeholder"
      }
    }
  }
}
```

<img width="100%" src="docs/screenshots/mcp-manage.png" alt="API 与 MCP 接入管理页实景图，展示连接端点、OAuth 2.1 与已授权客户端令牌列表">

</details>

<details>
<summary>展开移动端实景预览（三网状态 · 筛选排序 · 额度预估与实查）</summary>

<table>
<tr>
<td width="33%" align="center"><img width="100%" src="docs/screenshots/mobile-dashboard-dark.png" alt="移动端三网状态"><br>三网状态</td>
<td width="34%" align="center"><img width="100%" src="docs/screenshots/mobile-sort-light.png" alt="移动端筛选与排序"><br>筛选与排序</td>
<td width="33%" align="center"><img width="100%" src="docs/screenshots/mobile-admin-quota-dark.png" alt="移动端额度预估与实查"><br>额度预估与实查</td>
</tr>
</table>

</details>

## 30 秒极速上手

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tanpengsccd/CFSMX)

1. 点击一键部署，按引导创建 D1 与 Worker，将强随机值保存为 Worker 密钥 `API_SECRET`。
2. 打开你的[管理后台](https://panel.example.com/admin)（替换为自己的域名），以 `admin` 和初始密钥登录并修改密码。
3. 添加节点，在目标主机运行后台生成的一键探针命令，确认节点上线。

**Docker 自托管**：按[环境变量示例](.env.example)在 [docker-compose.yml](docker-compose.yml) 同级创建 `.env` 并设置 `API_SECRET`，执行 `docker compose up -d` 后从第 2 步继续。

<details>
<summary>常用快捷键与可选变量</summary>

- 后台按 `⌘K` / `Ctrl+K` 全局搜索并直达任意设置项。
- 跨域部署配置 `CORS_ALLOWED_ORIGINS`；对接 AI / 桌面客户端优先签发可撤销的 `read` 只读令牌。

</details>

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [部署指南](docs/DEPLOY.md) | Cloudflare Workers 一键部署、Docker、探针多面板共存与 R2 静态站开通 |
| [架构原理](docs/ARCHITECTURE.md) | 三侧独立域名隔离、跨 Zone 托管、十年延迟日归档与安全边界 |
| [AI 与 MCP 接入](docs/AI-MCP.md) | Remote MCP OAuth 2.1、Bearer Token、多站点 `stdio` 桥接与 uTools 授权 |

> [!WARNING]
> 截图均基于内置 Emerald Light 主题实拍。第三方主题可能暂未适配 R2 静态游客站与游客 14 项显隐裁剪，升级前请核对[主题开发契约](theme-develop.md)。

[MIT-NC 许可](LICENSE)（保留上游 MIT 声明） · 感谢 [huilang-me/CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor)、[cfsm-agent](https://github.com/huilang-me/cfsm-agent) 与上游社区。
