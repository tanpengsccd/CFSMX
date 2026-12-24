[← 返回首页 README](../README.md) · [English](../README_EN.md) · [Deployment](DEPLOY.md) · [Architecture](ARCHITECTURE.md) · [AI & MCP](AI-MCP.md)

# 部署与运维配置指南

CFSMX 基于单 Cloudflare Worker 全栈架构（`wrangler.toml`），静态前端产出 `./dist` 绑定 `ASSETS`，数据库绑定 `DB`（D1 `server-monitor-db`），实时广播绑定 `METRICS_BROADCASTER`（Durable Object `MetricsBroadcaster`），并内置每分钟与每小时 Cron 巡检任务。

你只需按需任选其一：
- **零服务器免费托管**：点击 **Deploy to Cloudflare** 按钮一键建库上线，配合每日自动追新；
- **自托管 VPS / NAS / 1Panel**：使用官方多架构 **Docker 镜像**（`workerd` 原生引擎 + `/data` SQLite 持久化卷，零业务分叉），一条 `docker compose up -d` 启动。

---

## 1. 部署方式（按操作负担从低到高）

### 方式一（推荐 · 零服务器免费）：Cloudflare Workers 一键部署 + 自动追新

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tanpengsccd/CFSMX)

1. **一键创建并上线**：点击上方按钮授权 GitHub 与 Cloudflare，系统会自动在你的 GitHub 账号下克隆仓库、创建 D1 数据库 `server-monitor-db` 与 Durable Object `MetricsBroadcaster`，并完成首次构建部署。
2. **填入必填密钥**：进入新部署的 Worker → **Settings → Variables and Secrets**，添加 Secret `API_SECRET`（建议高强度随机字符串，用于探针上报与首次后台登录）。
3. **开启每日自动追新**：打开刚刚生成的 GitHub 仓库 → **Actions** → 启用 **Upstream Sync**（[.github/workflows/sync.yml](../.github/workflows/sync.yml)），之后每日 UTC 00:00 自动拉取 `tanpengsccd/CFSMX` 最新提交（也可随时点击 **Run workflow** 手动同步）；推送后 Cloudflare Workers Builds 会自动触发构建并发布新版。

> [!TIP]
> 本工作流仅做快进合并（`--ff-only`），绝不强行覆盖你的本地改动；若上游某次更新了 `.github/workflows/` 文件导致 GitHub 默认 `GITHUB_TOKEN` 权限受限，只需在仓库页手动同步一次（或为该工作流配置带 `workflow` 权限的 PAT）即可恢复自动同步。

---

### 方式二（推荐 · 自托管 VPS/NAS/1Panel）：Docker Compose 一条命令部署

官方镜像 `ghcr.io/tanpengsccd/cfsmx:latest` 支持 `linux/amd64` 与 `linux/arm64`，底层使用 Cloudflare 官方 `workerd` / Miniflare 引擎原生运行同一份 Worker 代码，D1 与 Durable Objects 全部持久化到本地 `/data` SQLite 卷，内置每分钟/每小时 Cron 调度与容器健康检查。

#### 1) 极速启动（仅需 1 个必填变量）

在宿主机新建目录，下载 [docker-compose.yml](../docker-compose.yml) 与 [.env.example](../.env.example)：

```bash
mkdir -p cfsmx && cd cfsmx
curl -fsSLO https://raw.githubusercontent.com/tanpengsccd/CFSMX/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/tanpengsccd/CFSMX/main/.env.example
cp .env.example .env
# 编辑 .env，将 API_SECRET 替换为强随机密钥
nano .env

# 启动面板（默认监听 :8787，数据持久化在 ./data）
docker compose up -d
```

#### 2) 可选：开启每日自动更新镜像

仓库内置可选 `auto-update` profile，使用社区活跃维护的 `ghcr.io/nicholas-fedor/watchtower:latest`（原 `containrrr/watchtower` 已归档停更），仅监控带 `com.centurylinklabs.watchtower.enable=true` 标签的 `cfsmx` 容器：

```bash
docker compose --profile auto-update up -d
```

#### 3) 反向代理 HTTPS 与 WebSocket（WSS）简例

生产环境建议在前端挂 Nginx / Caddy / 1Panel OpenResty 启用 HTTPS，并透传 WebSocket 升级头（供实时监控 `/api/ws` 与探针 `/update` 使用）：

```nginx
server {
    listen 443 ssl http2;
    server_name panel.example.com;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 300s;
    }
}
```

#### 4) 数据备份与恢复

所有 D1 数据库（`/data/d1`）与 Durable Objects 状态（`/data/do`）均位于宿主机 `./data` 目录：

```bash
# 停机一致性备份（推荐）
docker compose stop cfsmx
tar -czf cfsmx-data-$(date +%F).tar.gz ./data
docker compose start cfsmx
```

---

### 方式三（进阶）：Fork 导入 / 本地 Wrangler CLI / GitHub Actions / 静态前台

<details>
<summary>Fork 手动导入 Cloudflare Workers Builds</summary>

1. **Fork 本仓库**至你的 GitHub 账号。
2. 登录 Cloudflare Dashboard → **Workers & Pages** → **Create** → 导入你 Fork 的仓库。
3. 填写构建与部署命令：
   - **Build command**：`npm run build:frontend`
   - **Deploy command**：`npx wrangler deploy`
4. 部署完成后，在 Worker **Settings → Variables and Secrets** 添加必填变量 `API_SECRET`，并确认 D1 绑定 `DB` 指向 `server-monitor-db`；启用仓库 **Actions → Upstream Sync** 即可每日自动追新。

</details>

<details>
<summary>本地 Wrangler CLI 部署（Node.js &gt;= 20）</summary>

```bash
git clone https://github.com/tanpengsccd/CFSMX.git
cd CFSMX
npm ci

# 首次创建 D1 数据库，并将返回的 database_id 填入 wrangler.toml
npx wrangler d1 create server-monitor-db

# 配置必填密钥并构建部署（等同于 npm run build:frontend && wrangler deploy）
npx wrangler secret put API_SECRET
npm run deploy
```

</details>

<details>
<summary>GitHub Actions 自动部署（deploy.yml）</summary>

仓库内置 [.github/workflows/deploy.yml](../.github/workflows/deploy.yml)，推送至 `main` 分支（跳过纯文档改动）或手动触发 `workflow_dispatch` 即可自动构建并发布。在仓库 **Settings → Secrets and variables → Actions** 中配置：

| Secret 名称 | 必填 | 说明 |
| :--- | :---: | :--- |
| `CF_API_TOKEN` | **是** | 具备 Workers Scripts、D1、Durable Objects 权限的 Cloudflare API Token |
| `CF_ACCOUNT_ID` | **是** | Cloudflare 账号 ID（未配置时自动跳过 Push 部署） |
| `D1_DATABASE_ID` | **是** | 已创建的 `server-monitor-db` 数据库 ID |
| `API_SECRET` | **是** | 探针上报密钥及后台首次登录初始密码 |
| `API_USER_NAME` | 否 | 自定义初始管理员用户名（默认 `admin`） |
| `CORS_ALLOWED_ORIGINS` | 否 | 跨域白名单（独立前台或多站点聚合时填写） |

</details>

<details>
<summary>静态前台 / GitHub Pages 独立托管</summary>

如需将监控展示页单独托管在 GitHub Pages 或其他静态空间（并可聚合多个 Worker 后端）：

- **本地构建**：将 `API_BASE` 设为 [管理域](https://panel.example.com)（多站点用英文逗号分隔）后执行 `npm run build:github-page`，将生成的 `./dist` 上传至静态托管。
- **GitHub Pages 自动部署**：使用仓库内置 [.github/workflows/deploy-github-page.yml](../.github/workflows/deploy-github-page.yml)，在 Actions Secrets 中配置 `API_BASE`（可选 `TITLE`、`BACKGROUND_IMAGE`、`CSP_STATIC`、`CSP_API`），同时确保各后端已在 `CORS_ALLOWED_ORIGINS` 中放行静态站点来源。

</details>

---

## 2. 完整环境变量说明

| 变量名 | 必填 | 适用环境 | 说明 |
| :--- | :---: | :---: | :--- |
| `API_SECRET` | **是** | 全部 | Agent 单向上报密钥，同时作为首次登录管理台的初始密码（建议使用随机强密码，避免易转义特殊字符；Docker 启动时未设置会拒绝启动） |
| `CORS_ALLOWED_ORIGINS` | 否 | 全部 | 允许浏览器跨域访问 API 的来源白名单（独立前台或多站点聚合时填写，英文逗号分隔） |
| `MCP_API_KEY` | 否 | 全部 | `/mcp` 与 `/api/v1/*` 的静态环境变量兜底密钥（长度 ≥ 16 位，具备 `full` 权限；更推荐在管理台签发可随时吊销的独立 Token） |
| `API_USER_NAME` | 否 | 全部 | 未在管理台设置自定义管理员账号时的默认登录名（默认为 `admin`） |
| `API_BASE` | 否 | 静态前台 | 指定后端 API 地址，支持英文逗号分隔聚合多站点 |
| `CFSMX_PORT` / `PORT` | 否 | Docker | Compose 宿主机端口（`CFSMX_PORT`，默认 `8787`）/ 容器内监听端口（`PORT`，默认 `8787`） |
| `DATA_DIR` | 否 | Docker | 容器内持久化 SQLite 根目录（默认 `/data`） |
| `TZ` | 否 | Docker | 容器时区（如 `Asia/Shanghai`，默认 `UTC`） |

---

## 3. 首次登录与安全加固

1. **首次登录**：部署完成后访问 [管理页](https://panel.example.com/admin#/admin)（请替换示例域名），默认用户名 `admin`（或 `API_USER_NAME`），初始密码为 `API_SECRET`。
2. **立即改密**：登录后第一时间前往 **账号与安全** 修改独立管理员账号与密码；系统会自动生成并持久化 32 字节随机 JWT Secret，所有后续配置（Passkey、Turnstile、通知渠道、Cloudflare DDNS、主题外观）均安全存入数据库，无需写入仓库代码。
3. **推荐安全组合**：
   - 绑定 **Passkey（FIDO2）** 免密硬件/生物登录；
   - 开启 **Cloudflare Turnstile** 人机校验与自定义 **User-Agent 防扫规则**；
   - 为支持 API Token 的只读客户端单独签发 `read` 令牌，按需撤销。旧版 App 访问口令已弃用。
   - 高危操作（签发/吊销 Token、清空历史等）内置 **Tier 2 管理员密码复核** 与全量 **操作审计日志**。
4. **私有 CMDB 数据隔离**：厂商、实例 ID、SSH 别名/端口/用户、续费与控制面板链接存储在独立侧挂表 `server_asset_meta`，公开首页 API 零泄露，仅管理后台与受权 API/MCP 可见。

### 三步启用自托管 CF 盾、DDNS 和 Turnstile

以下以 Workers 部署为例。Docker 直连实例的外部路由由反向代理配置。

![三侧路由拓扑与完整授权](screenshots/feature-cloudflare-routing-split.png)

1. **校验主令牌**。在管理域打开「系统设置 → Cloudflare 路由与防护」，点击「一键创建 CFSMX 最完整权限 Token」，预填用户级 Token 的 12 项权限（Zone 与 Account 各 6 项），也可用向导按功能缩减。只授权目标账户与区域，粘贴一次并校验。系统自动发现 Account ID 与 Zone，多账户时选定目标。D1 保存校验结果，无需每次进页重测。未校验时依赖项锁定。12/12 表示完整体检通过，拓扑中的计数仅针对当前路径，写权限仍需在实际同步时验证。
2. **分域并建路**。保留 [管理域](https://panel.example.com)，开启公开访问，在「Cloudflare 路由与防护」添加 [游客域](https://status.example.org)，填写 [上报域](https://report.example.com) 并生成高熵路径。保存后用「边缘一键建路」配置代理 DNS 与 Workers Route，预览并合并 Edge WAF 和每 IP 10 秒限流规则。迁移期间保留旧上报入口，逐台更新命令并确认在线，再启用独占、关闭旧入口并重新同步规则。[查看三域与护盾状态图](ARCHITECTURE.md)
3. **开启集成**。打开 DDNS 主开关，在节点绑定目标域名。打开 Turnstile 前勾选「同步纳入游客专用域」，按需选择保护范围，由系统创建或复用 Widget 并保存密钥。「Cloudflare 路由与防护」中可启用 Surge Shield 自动熔断，先用标准灵敏度观察实时指标。

**告警与通知**支持 Telegram、飞书、钉钉、企业微信、Bark、SMTP、Server酱、WxPusher、Gotify、OneBot 和 Webhook 共 11 种渠道。先测试并保存启用的渠道，再打开 DNS 变更通知。告警并发投递。

---

### 开通 R2 静态游客站

1. 在 [Cloudflare 控制台](https://dash.cloudflare.com/) 选择 Worker 所在账户，打开 R2 Object Storage，按提示绑定信用卡或 PayPal 并激活订阅。开通本身免费，超出免费额度会计费。
2. 返回「Cloudflare 路由与防护」重新体检。确认 R2、Cache Rules、Transform Rules 权限齐全，授权范围覆盖每个游客 Zone。R2 通过 API 管理，无须增加 Worker 绑定。
3. 选择独立游客域和 R2 模式，先预检域名归属、路由冲突和规则余量。核对待解绑的 Worker 域名，再确认切换。下载每个 Zone 的 WAF 写前备份。
4. 发布后用无痕窗口打开[游客站示例](https://status.example.org)对应的自有域名，检查快照时间和公开节点。管理、上报继续使用原入口。

在「额度预估与实查」点击「刷新实查」。虚线按节点数和周期估算，实线显示实际用量，绿色表示正常。对比前先看统计周期和范围，账号数据可能包含其他项目，未查不代表零用量。

## 4. Cloudflare Free Plan 额度防护要点

CFSMX 针对 Cloudflare 免费额度做了多项内建护航，建议按需在管理台核查 **Cloudflare 路由与防护 → 额度预估与实查**：

- **按需 WSS 时段调度**：仅在配置的高峰时段或有前台活跃订阅时启用 Agent WSS 上报，其余时段自动降频回落 HTTP POST，避免空耗 Durable Objects 时长；并支持设置 `frontend_ws_timeout_minutes` 限制单条前端长连接寿命。
- **Isolate 120s 鉴权缓存 & Token 写库节流**：高频 API/MCP 请求命中 Isolate 内存缓存，`last_used_at` 写库做 60 分钟节流，大幅压低 D1 写入行数。
- **短期历史按周轮换**。UTC 周日从 00:00 起，整点任务先将截至周六的延迟和丢包回填到 `latency_daily_rollup`。未完成时保留原表，回填完成后在当日整点补轮换。日归档可查询最近十年（3650 天），清空短期明细不会清除日归档。
- **版本升级建表**：升级代码若涉及新增字段，在后台或通过 `POST /updateDatabase` 执行一键结构迁移。

---

## 5. 探针安装与延伸文档

- **Go 探针部署**：[huilang-me/cfsm-agent](https://github.com/huilang-me/cfsm-agent)（单向上报，无 WebSSH / 无远程命令通道，支持 Linux / Alpine / OpenWrt / macOS / Windows / 群晖 DSM / 飞牛 fnOS / 非 root 与 Docker）；管理台添加节点后可直接复制一键安装命令。
- **AI & MCP 接入**：[docs/AI-MCP.md](AI-MCP.md)
- **完整接口与数据结构手册**：[API.md](../API.md)
- **主题开发与 AI 提示词**：[theme-develop.md](../theme-develop.md) · [theme-ai-prompt.md](../theme-ai-prompt.md)
- **iOS Scriptable 桌面小组件**：[ios-scriptable-widget.js](../scripts/ios-scriptable-widget.js) · [ios-scriptable-widget-multi.js](../scripts/ios-scriptable-widget-multi.js) · [ios-scriptable-widget-ping.js](../scripts/ios-scriptable-widget-ping.js)
- **本地开发与测试指南**：[test/README.md](../test/README.md)
