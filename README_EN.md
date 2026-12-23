<div align="center">
<h1>CFSMX</h1>

<strong>Server monitoring on Cloudflare’s free tier, with no control server to maintain</strong>

<p><a href="README.md">简体中文</a> · <a href="README_EN.md">English</a></p>
<p>Built on <a href="https://github.com/huilang-me/CF-Server-Monitor">huilang-me/CF-Server-Monitor</a>. Thanks to the upstream author for the monitoring and probe foundations.</p>

<img alt="Workers and Docker" src="https://img.shields.io/badge/Workers-Docker-047857?style=flat-square">
<img alt="OpenAPI 3.1 and MCP" src="https://img.shields.io/badge/OpenAPI_3.1-MCP-0369A1?style=flat-square">
<img alt="MIT" src="https://img.shields.io/badge/License-MIT-475569?style=flat-square">

<p><a href="docs/DEPLOY.md">Deploy</a> · <a href="docs/ARCHITECTURE.md">Architecture</a> · <a href="docs/AI-MCP.md">AI and desktop clients</a></p>
</div>

<img width="100%" src="docs/screenshots/hero-dashboard-split.png" alt="32 servers sorted by bandwidth with latency and loss for three carriers">

<p align="center"><sub>14 regions · 32 simulated servers · Dark and light themes</sub></p>

## What you can do

- **Find bottlenecks.** Sort by bandwidth, latency or packet loss and compare CPU, memory and disk usage.
- **Share status.** R2 serves public snapshots without Worker requests. D1 keeps up to ten years of daily latency summaries.
- **Protect access.** Separate admin, visitor and probe routes, enable Zero Trust and back up WAF rules automatically before writes.
- **Track quotas.** Compare dashed estimates with measured usage. Solid green bars indicate normal usage.
- **Get alerts.** Send notifications across 11 channels in parallel and update DDNS when addresses change.
- **Connect tools.** Query servers through OpenAPI 3.1, MCP or the [uTools plugin](https://github.com/tanpengsccd/cfsm-utools-plugin).

## Product tour

### Cloudflare routing and protection

Trace each route and check its dependencies alongside all 12 permissions.

<img width="100%" src="docs/screenshots/feature-cloudflare-routing-split.png" alt="Cloudflare · Zero Trust · R2 · 12/12">

### API and MCP access

Copy connection URLs for Claude, Codex or Cursor and issue separate read-only or read/write tokens.

<img width="100%" src="docs/screenshots/feature-mcp-ops-split.png" alt="REST API v1 · MCP · OpenAPI 3.1 · uTools">

### On mobile

<table>
<tr>
<td width="33%" align="center"><img width="100%" src="docs/screenshots/mobile-dashboard-dark.png" alt="Dashboard"><br>Carrier health</td>
<td width="34%" align="center"><img width="100%" src="docs/screenshots/mobile-sort-light.png" alt="Sort"><br>Filter and sort</td>
<td width="33%" align="center"><img width="100%" src="docs/screenshots/mobile-admin-quota-dark.png" alt="Quota"><br>Estimated vs. actual</td>
</tr>
</table>

## Architecture in 15 seconds

```mermaid
flowchart LR
  V[Visitors] -->|Zero Worker requests| R[CDN + static R2 site]
  A[Admins] --> Z[Zero Trust / WAF] --> W[Worker]
  P[Probes] --> H[Report host] --> W
  W --> B[Durable Objects] --> D[(D1 daily archive)]
  W -.Scheduled snapshots.-> R
```

- **Hosting.** Use your own Cloudflare account or run Docker on your server.
- **Data.** Visitors read public snapshots directly. Scheduled publishing still uses write quotas.
- **Probes.** Outbound reporting requires no inbound ports and provides no remote shell.
- **Isolation.** Keep admin credentials on the management host. See [access boundaries](docs/ARCHITECTURE.md).

## Quick start in 30 seconds

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tanpengsccd/CFSMX)

1. Deploy, create the prompted resources and set a strong random `API_SECRET` as a Worker secret.
2. Open the [admin page](https://panel.example.com/admin) on your domain, sign in as `admin` with the secret and change the password.
3. Add a server, run its generated probe command on the host and check that it comes online.

**Docker** — Create .env from the [example](.env.example) beside [Compose](docker-compose.yml), set `API_SECRET`, run `docker compose up -d` and continue from step 2.

<details>
<summary>Optional settings and shortcuts</summary>

- Press ⌘K / Ctrl+K to search admin settings.
- Set `CORS_ALLOWED_ORIGINS` for cross-origin access. Prefer revocable read-only tokens for clients.

</details>

## Guides

| Guide | Topics |
| --- | --- |
| [Deployment](docs/DEPLOY.md) | Workers, Docker, probes and R2 setup |
| [Architecture](docs/ARCHITECTURE.md) | Cross-zone hosting, latency archives and security |
| [AI / MCP](docs/AI-MCP.md) | OAuth, REST and uTools authorization |

> [!WARNING]
> Screenshots use the built-in Emerald Light theme. Third-party themes may lack sorting or static site support. Check the [theme contract](theme-develop.md) before upgrading.

[MIT License](LICENSE) · Thanks to [cfsm-agent](https://github.com/huilang-me/cfsm-agent) and the upstream community.
