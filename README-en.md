<div align="center">
<h1>CFSMX</h1>
<strong>Self-hosted VPS monitoring built for the Cloudflare free tier</strong><br>
Your own edge shield · Automatic DDNS and Turnstile setup · 22 MCP tools · uTools desktop plugin

<p>Thanks to <a href="https://github.com/huilang-me/CF-Server-Monitor">huilang-me/CF-Server-Monitor</a>. We rebuilt the UI and edge security and added AI and desktop tools.</p>

<a href="docs/DEPLOY.md"><img alt="CF Workers / Docker" src="https://img.shields.io/badge/CF_Workers-Docker-059669?style=flat-square"></a>
<img alt="Built-in Emerald Light" src="https://img.shields.io/badge/Built_in-Emerald_Light-047857?style=flat-square">
<a href="docs/ARCHITECTURE.md"><img alt="Self-hosted CF Shield and three isolated hosts" src="https://img.shields.io/badge/CF_Shield-3_Hosts-0F766E?style=flat-square"></a>
<a href="docs/AI-MCP.md"><img alt="MCP 22 Tools + OAuth 2.1" src="https://img.shields.io/badge/MCP_22_Tools-OAuth_2.1-0E7490?style=flat-square"></a>
<a href="API.md"><img alt="REST API v1 · 29 Endpoints" src="https://img.shields.io/badge/REST_v1-29_Endpoints-0369A1?style=flat-square"></a>
<a href="https://github.com/tanpengsccd/cfsm-utools-plugin"><img alt="uTools plugin" src="https://img.shields.io/badge/uTools-Plugin-047857?style=flat-square"></a>

<p><a href="README.md">简体中文</a> · <a href="docs/DEPLOY.md">Deployment</a> · <a href="docs/ARCHITECTURE.md">Architecture</a> · <a href="docs/AI-MCP.md">AI / MCP</a> · <a href="https://github.com/tanpengsccd/cfsm-utools-plugin">uTools plugin</a></p>

<img width="100%" src="docs/screenshots/hero-split-monitor.png" alt="Resource use, traffic allowances and carrier latency for 10 nodes worldwide">
<sub>Built-in Emerald Light · Dark on the left, light on the right · Synthetic data · Settings arranged in two columns for comparison</sub>
</div>

> [!NOTE]
> Emerald Light now ships with CFSMX. Old theme URLs fall back to the built-in version. Default settings retain support for the legacy `cfsm` protocol and existing agents. You may need to [adapt third-party themes](theme-develop.md).

## Highlights

- **Three hosts, one shield.** Isolate admin routes, return 404 on the public host and randomize the ingest path. Preview and merge Edge WAF rules, set per-IP 10-second limits and serve Surge Shield snapshots on spikes.
- **One Cloudflare user token.** Preset six permissions, discover account and zone IDs and cache checks in D1. Unlock DDNS and Turnstile switches, include public hosts and send alerts in parallel across 11 channels.
- **AI and automation.** Use 22 `cfsmx_*` tools via Streamable HTTP MCP and OAuth 2.1 or 29 REST v1 endpoints with OpenAPI 3.1. Get read or full access, masked secrets and on-demand agent commands.
- **Official [uTools plugin](https://github.com/tanpengsccd/cfsm-utools-plugin).** Search with `vps` or `sm` in v7/v8 on macOS, Windows or Linux. Prefill read or full access, launch SSH, sync DDNS per host and undo deletion within 10 seconds.

<table>
<tr>
<td width="50%" align="center"><img width="100%" src="docs/screenshots/feature-cf-shield-ddns-split.png" alt="Token checks and Cloudflare integrations"><br><sub>CF Shield · Automatic DDNS / Turnstile setup · Masked secrets</sub></td>
<td width="50%" align="center"><img width="100%" src="docs/screenshots/feature-mcp-utools-split.png" alt="API addresses and token scopes"><br><sub>22 MCP tools · OAuth 2.1 · uTools tokens · <a href="https://panel.example.com/api/v1/openapi.json">Correct OpenAPI URL</a></sub></td>
</tr>
</table>

## How it works in 15 seconds

```mermaid
flowchart LR
  A[VPS agent] -->|Outbound| I[Hidden ingest host] --> W[Worker]
  V[Visitor] --> P[Public host · Edge WAF] --> S[Surge Shield] --> W
  M[Admin · AI · uTools] --> H["Admin host · MCP / REST v1"] --> W
  W --> D[("D1 / DO")]
```

- **Where does it run?** Use your Cloudflare account or Docker on a VPS or NAS.
- **Where does data go?** Directly to your instance, stored in D1 or on your disk.
- **How does it save quota?** Agents use outbound HTTPS. WSS starts on demand. No inbound ports needed.
- **Who has access?** Visitors see public data. No remote shell or token-based password changes. [Security →](docs/ARCHITECTURE.md)

## 30-second quick start

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tanpengsccd/CFSMX) Set a strong random `API_SECRET` on your Worker.<br>
**Docker** — Copy [the example](.env.example) to .env beside [Compose](docker-compose.yml), set `API_SECRET` and run `docker compose up -d`.<br>
[Sign in](https://panel.example.com/admin#/admin) on your domain as `admin` with the secret. Change the password, add a node and copy its install command.

<details>
<summary>Key environment variables</summary>

| Variable | Purpose |
| --- | --- |
| `API_SECRET` | Required for agent reports and initial admin login |
| `MCP_API_KEY` | Optional full-access fallback. Prefer revocable tokens. |
| `CORS_ALLOWED_ORIGINS` | Optional comma-separated list of allowed origins |

[All variables and upgrade steps](docs/DEPLOY.md)
</details>

<details>
<summary>Connect AI clients and uTools in three steps</summary>

1. Add [https://panel.example.com/mcp](https://panel.example.com/mcp) on your domain as a remote MCP server in ChatGPT, Claude, Cursor, Codex or Antigravity.
2. Authorize with OAuth 2.1 where supported or use a read-only Bearer token. Include v1 in the [OpenAPI URL](https://panel.example.com/api/v1/openapi.json).
3. Enter your admin host in the [uTools plugin](https://github.com/tanpengsccd/cfsm-utools-plugin). [Prefill a token with action=create_token](https://panel.example.com/admin#/admin?tab=api_tokens&action=create_token), review its scope and confirm.

</details>

<details>
<summary>Build and test locally</summary>

```sh
npm ci && npm run build
npm run test:all
npx wrangler deploy --dry-run
```

</details>

| [Deployment](docs/DEPLOY.md) | [Architecture](docs/ARCHITECTURE.md) | [AI / MCP](docs/AI-MCP.md) | [API reference](API.md) | [Themes](theme-develop.md) | [uTools](https://github.com/tanpengsccd/cfsm-utools-plugin) |
| --- | --- | --- | --- | --- | --- |

Thanks to [cfsm-agent](https://github.com/huilang-me/cfsm-agent), Vue 3, Vite, Tailwind CSS, ECharts, vue-echarts and Cloudflare Workers. [MIT License](LICENSE).
