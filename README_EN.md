<div align="center">
<h1>CFSMX</h1>

<strong>Cloudflare-native server monitor · resilient R2 static status pages · built-in DDNS · 14-metric guest redaction · native MCP</strong>

<p><a href="README.md">简体中文</a> · <a href="README_EN.md">English</a></p>
<p>Evolved from <a href="https://github.com/huilang-me/CF-Server-Monitor">huilang-me/CF-Server-Monitor</a>. Thanks to the upstream author for the monitoring and agent foundations.</p>

<img alt="Workers R2 D1" src="https://img.shields.io/badge/Cloudflare-Workers_%C2%B7_R2_%C2%B7_D1-047857?style=flat-square">
<img alt="DDNS and Zero Trust" src="https://img.shields.io/badge/DDNS-Zero_Trust-0F766E?style=flat-square">
<img alt="OpenAPI 3.1 and MCP" src="https://img.shields.io/badge/OpenAPI_3.1-MCP_22_Tools-0369A1?style=flat-square">
<img alt="MIT-NC" src="https://img.shields.io/badge/License-MIT--NC-475569?style=flat-square">

<p><a href="docs/DEPLOY.md">Deployment</a> · <a href="docs/ARCHITECTURE.md">Architecture</a> · <a href="docs/AI-MCP.md">AI &amp; MCP</a></p>
</div>

<img width="100%" src="docs/screenshots/hero-dashboard-split.png" alt="CFSMX dark and light split desktop dashboard showing 10 sanitized demo servers, status and region filter divider, traffic forecast and carrier latency">

<p align="center"><sub>9 regions · 10 sanitized demo nodes · Dark and light themes (built-in Emerald Light)</sub></p>

## Core capabilities

### 0. 🛡️ Cloudflare-hosted static status pages (resilient & hard to take down)

Publish your public status page to a dedicated **R2 + Cloudflare CDN visitor host** (such as `status.example.com`):

- **Zero Worker compute on visitor traffic**: Public views hit Cloudflare edge cache and R2 static snapshots directly—**0 Worker requests and 0 D1 reads per visit**—withstanding traffic spikes, scraping, and DDoS without burning free-tier quotas.
- **Physical control-plane isolation**: The visitor host serves public snapshots only, while the admin console, APIs, and database remain isolated on the management host behind optional Cloudflare Access Zero Trust, Edge WAF, and Turnstile.

### 1. 🌐 Built-in Cloudflare DDNS

Monitor probes detect public **IPv4 / IPv6** changes on every heartbeat and incrementally sync `A` / `AAAA` records directly to Cloudflare DNS across multiple domains and zones—turning your existing monitoring agents into a zero-extra-daemon DDNS engine.

<details>
<summary>View per-node DDNS configuration screenshot (dual-stack A / AAAA sync)</summary>

<img width="100%" src="docs/screenshots/ddns-manage.png" alt="Per-node Cloudflare DDNS modal showing detected IPv4/IPv6 addresses and synced jp.example.com record">

</details>

### 2. 🗺️ Full Cloudflare hosting topology

The admin console renders a live interactive three-lane topology covering **Admin / R2 Static Visitor / VPS Agent** isolation, Edge WAF, Zero Trust, Turnstile, Surge Shield, scheduled R2 snapshot pushes, and a 12/12 least-privilege token health check.

<img width="100%" src="docs/screenshots/cf-hosting-topology.png" alt="CFSMX full Cloudflare hosting topology showing Admin Host, R2 Static Visitor Host, dedicated Agent Host, and 12/12 ready permissions">

#### Architecture in 15 seconds

```mermaid
flowchart LR
  V[Visitors] -->|0 Worker requests| R[CDN + static R2 site]
  A[Admins] --> Z[Edge WAF / Zero Trust] --> W[CFSMX Worker]
  P[Agents] --> H[Dedicated report host] --> W
  W --> B[Durable Objects] --> D[(D1 daily archive)]
  W -.120s snapshot push.-> R
  W -.Incremental IP sync.-> N[Cloudflare DNS / DDNS]
```

- **Where it runs**: Directly inside your own Cloudflare account’s free tier (or self-hosted via Docker)—no separate control VPS required.
- **Who sees traffic**: Requests go straight to your own Cloudflare account with no third-party relay.
- **How agents report**: Defaults to the cross-platform Rust probe [`cfsmx-agent`](https://github.com/tanpengsccd/cfsmx-agent) (outbound-only reporting, local offline spooling, tiered rate-limited backfill, and multi-mirror fallback, with legacy Go agent compatibility)—needing zero inbound ports and dropping into low-frequency polling when nobody is watching.
- **How isolation works**: No remote shell, three-host traffic separation, and a dedicated private CMDB sidecar table. See [Architecture & security boundaries](docs/ARCHITECTURE.md).

### 3. 👁️ 14-metric guest visibility redaction (true server-side stripping)

Keep daily monitoring clean, then click **Guest Visibility** in the toolbar to toggle any of 14 metric categories in place via column/KPI eye badges or the flat 14-item popover (CPU spec, traffic quota, live bandwidth, CPU/RAM/disk/GPU, carrier probes, location/flags, connections, price, expiry, tags, OS/uptime):

- **Stripped at all 4 server exits**: Fields are pruned in Worker HTTP, history endpoints, Durable Objects WebSocket broadcasts, and R2 static snapshots—nothing leaks in DevTools network payloads.
- **Smart merged-cell retention & instant preview**: Hiding cumulative traffic still keeps live bandwidth intact; toggle **Visitor Preview** for one-click WYSIWYG verification.

<img width="100%" src="docs/screenshots/guest-visibility-inline.png" alt="In-place 14-metric guest visibility configuration showing the flat 280px popover, KPI and header eye badges, and partial merged-cell retention">

### 4. 🤖 Native MCP AI management

Built-in **Streamable HTTP MCP (`/mcp`, 22 tools + OAuth 2.1)** and **OpenAPI 3.1 / REST API v1** let Claude, Cursor, Antigravity, or the [uTools plugin](https://github.com/tanpengsccd/cfsm-utools-plugin) inspect server health, history, DDNS, Cloudflare usage, and audit logs with revocable read-only or full-scope tokens (see [AI & MCP Guide](docs/AI-MCP.md)).

<details>
<summary>Expand MCP client JSON snippet and admin screenshot</summary>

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

<img width="100%" src="docs/screenshots/mcp-manage.png" alt="API and MCP admin screen showing connection endpoints, OAuth 2.1, and authorized client tokens">

</details>

<details>
<summary>Expand mobile screenshots (carrier health · filter &amp; sort · quota estimates)</summary>

<table>
<tr>
<td width="33%" align="center"><img width="100%" src="docs/screenshots/mobile-dashboard-dark.png" alt="Mobile carrier health"><br>Carrier health</td>
<td width="34%" align="center"><img width="100%" src="docs/screenshots/mobile-sort-light.png" alt="Mobile filter and sort"><br>Filter and sort</td>
<td width="33%" align="center"><img width="100%" src="docs/screenshots/mobile-admin-quota-dark.png" alt="Mobile quota estimates"><br>Estimated vs. actual</td>
</tr>
</table>

</details>

## Quick start in 30 seconds

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tanpengsccd/CFSMX)

1. Click Deploy, create the prompted D1 database and Worker, and save a strong random `API_SECRET` as a Worker secret.
2. Open your [admin console](https://panel.example.com/admin) on your domain, sign in as `admin` with `API_SECRET`, and change the password.
3. Add a server, run the generated one-line agent install command on the target host, and verify it comes online.

**Docker self-hosting**: Copy [.env.example](.env.example) to `.env` beside [docker-compose.yml](docker-compose.yml), set `API_SECRET`, run `docker compose up -d`, and continue from step 2.

<details>
<summary>Shortcuts and optional environment variables</summary>

- Press `⌘K` / `Ctrl+K` in the admin console to search and jump to any setting.
- Set `CORS_ALLOWED_ORIGINS` for cross-origin deployments; prefer revocable `read` tokens for AI and desktop clients.

</details>

## Guides

| Guide | Topics |
| --- | --- |
| [Deployment](docs/DEPLOY.md) | One-click Workers deploy, Docker, multi-panel agent coexistence, and R2 static setup |
| [Architecture](docs/ARCHITECTURE.md) | Three-host isolation, cross-zone hosting, 10-year latency archive, and security boundaries |
| [AI &amp; MCP](docs/AI-MCP.md) | Remote MCP OAuth 2.1, Bearer tokens, multi-site `stdio` bridge, and uTools authorization |

> [!WARNING]
> Screenshots use the built-in Emerald Light theme. Third-party themes may not yet support R2 static visitor publishing or 14-metric guest redaction. Check the [theme contract](theme-develop.md) before upgrading.

[MIT-NC License](LICENSE) (upstream MIT notice preserved) · Thanks to [huilang-me/CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor), [cfsm-agent](https://github.com/huilang-me/cfsm-agent), and the upstream community.
