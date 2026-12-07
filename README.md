<div align="center">
  <img src="./images/9router.png?1" alt="TRouter dashboard" width="800"/>

  # TRouter

  **One OpenAI-compatible endpoint for all your AI subscriptions, API keys and free tiers.**
  Quota-aware account routing, per-role model combos, prompt-cache control and deep usage analytics.

  [![Ko-fi](https://img.shields.io/badge/Ko--fi-tasarren-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/tasarren)
  [![X](https://img.shields.io/badge/X-@tasarren-000000?logo=x&logoColor=white)](https://x.com/tasarren)
  [![GitHub Sponsors](https://img.shields.io/badge/Sponsor-tasarren-EA4AAA?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/tasarren)
  [![Stars](https://img.shields.io/github/stars/tasarren/TRouter?style=flat&logo=github)](https://github.com/tasarren/TRouter/stargazers)
  [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
  [![Node](https://img.shields.io/badge/node-22.23-339933?logo=node.js&logoColor=white)](.nvmrc)

  🇺🇸 English • [🇪🇸 Español](./i18n/README.es-ES.md)

  [Quick start](#quick-start) • [Configuration](#configuration) • [Features](#features) • [Combos](#combos-per-role-routing) • [Accounts](#account-strategies) • [Usage analytics](#usage-analytics) • [Headers](#response-headers) • [Development](#development)
</div>

---

## What it is

TRouter is a self-hosted AI gateway with a web dashboard. Point Claude Code, Codex, OpenCode, Cursor, Cline or any OpenAI-compatible client at one URL. TRouter picks the provider, the account and the model, translates the request format, and streams the answer back.

```
Client (Claude Code, Codex, OpenCode, Cursor, ...)
        │  http://your-host:20128/v1
        ▼
TRouter ── combo ── provider ── account ──▶ Claude, Codex, NaN, OpenCode Go, Gemini, Antigravity, ...
        │  format translation (OpenAI ⇄ Claude ⇄ Gemini ⇄ Responses)
        │  token savers (RTK, Caveman, Ponytail, Headroom)
        └─ usage, quota and latency recorded per request
```

TRouter started as a fork of [9Router](https://github.com/decolua/9router) and is now developed on its own. Some internal names (`9router-app`, `~/.9router`) are kept for compatibility.

## Quick start

You need Docker with Compose. Three commands:

```bash
git clone https://github.com/tasarren/TRouter.git trouter && cd trouter
cp .env.example .env        # change the four secrets at the top
docker compose up -d        # pulls ghcr.io/tasarren/trouter:latest
```

To build from source instead, run `docker compose up -d --build`. Pin a version with `TROUTER_VERSION=0.1.0` in `.env`. `.env` points Compose at `docker/compose.yaml`; Headroom, Traefik and Swarm files are in `docker/` too.

Open http://localhost:20128/dashboard and log in with `INITIAL_PASSWORD`. Data stays in the `trouter-data` volume. Updates, backups, HTTPS, Traefik, Swarm and Headroom: [DOCKER.md](DOCKER.md).

### First setup in the dashboard

1. **Providers**: connect your accounts (OAuth login or API key).
2. **Endpoint & Key**: create an API key and turn on **Require API key**.
3. **Combo & Vision Adapter** (optional): group models into a combo such as `Senior`.
4. **Settings → Routing Strategy** (optional): choose how accounts are picked.

### Connect a client

Any OpenAI-compatible client works. Set:

| Setting | Value |
|---|---|
| Base URL | `http://localhost:20128/v1` |
| API key | the key from **Endpoint & Key** |
| Model | `provider/model` such as `cc/claude-sonnet-5-5` or `cx/gpt-6.1-terra`, or a combo name such as `Senior` |

Examples:

```bash
# Claude Code
export ANTHROPIC_BASE_URL=http://localhost:20128/v1
export ANTHROPIC_AUTH_TOKEN=<your TRouter key>

# Codex, OpenCode and other OpenAI clients
export OPENAI_BASE_URL=http://localhost:20128/v1
export OPENAI_API_KEY=<your TRouter key>

# Check
curl http://localhost:20128/v1/models -H "Authorization: Bearer <your TRouter key>"
```

**CLI Tools** in the dashboard writes the config for Claude Code, Codex, OpenCode, Cline, Kilo, Droid and others in one click.

## Configuration

Settings come from two places:

- **`.env`**: secrets and server settings, read at startup. Restart after a change (`docker compose up -d`).
- **Dashboard**: providers, accounts, combos, keys and routing, stored in the database. Changes apply at once.

| Variable | Default | What it does |
|---|---|---|
| `INITIAL_PASSWORD` | `123456` | Dashboard password until you change it in Settings. |
| `JWT_SECRET` | generated into the data volume | Signs the dashboard session cookie. |
| `API_KEY_SECRET` | built-in value | Signs client API keys. Changing it invalidates existing keys. |
| `MACHINE_ID_SALT` | built-in value | Part of the API key format. Changing it invalidates existing keys. |
| `BASE_URL`, `NEXT_PUBLIC_BASE_URL` | `http://localhost:20128` | Public URL shown in the dashboard and in generated client configs. |
| `AUTH_COOKIE_SECURE` | `false` | Set `true` behind HTTPS. |
| `ENABLE_REQUEST_LOGS` | `false` | Full request dumps on disk. Large: local debugging only. |
| `OBSERVABILITY_ENABLED` | `true` | Keeps recent request details for **Usage → Details**. |
| `TZ` | container time zone | Day boundaries for usage totals. |
| `STREAM_FIRST_CHUNK_TIMEOUT_MS` | `200000` | Wait for the first token. Raise for slow reasoning models. |
| `STREAM_STALL_TIMEOUT_MS` | `360000` | Wait between tokens. |
| `HTTPS_PROXY`, `NO_PROXY` | none | Outbound proxy for provider calls. Per-account proxies are in **Proxy Pools**. |
| `HEADROOM_URL` | `http://localhost:8787` | Headroom token saver. |
| `DATA_DIR` | `/app/data` in Docker, else `~/.9router` | Where the database lives. |

> **Security:** change the four secrets before you expose TRouter, and turn on **Require API key**. Without it, anyone who reaches the URL can use your accounts. The database holds your OAuth tokens and API keys: protect the volume and its backups.

### Without Docker

Requires Node.js 22 (see `.nvmrc`).

```bash
cp .env.example .env
npm install
npm run build && PORT=20128 HOSTNAME=0.0.0.0 npm run start    # production
npm run dev                                                 # development on port 20127
```

## Features

| Area | What you get |
|---|---|
| Providers | 100+ provider definitions: subscriptions (Claude Code, Codex, Gemini CLI, Antigravity, GitHub Copilot, Kiro, ...), API-key providers (NaN, OpenCode Go, DeepSeek, GLM, MiniMax, OpenRouter, ...), free tiers and self-hosted OpenAI-compatible servers. |
| Format translation | OpenAI Chat, OpenAI Responses, Claude Messages and Gemini, with tool calls, thinking blocks and images. |
| Combos | Named model lists with per-combo strategy, fallback stickiness, per-member prompt-cache TTL and effort clamping. |
| Accounts | Several accounts per provider with Fill first, Round robin or Reset first (quota-aware) selection, session affinity and cooldowns. |
| Live quota | 5h and weekly quota read from Claude and Codex response headers on every request, plus the provider usage APIs. |
| Usage analytics | Token types (input, cache read, cache write, output), cache hit rate, failures, p50/p95/p99 latency and TTFT, cost, any time range down to 1-second buckets. |
| Token savers | RTK (tool output compression), Caveman (terse replies), Ponytail (minimal code), optional Headroom proxy. |
| Request identity | Per provider and per account request headers and client identity profiles. |
| Media | Embeddings, rerank, speech-to-text, text-to-speech and image generation/editing where the provider supports them. |
| Security | API keys with per-key model restrictions, dashboard login, optional SSO, outbound proxy pools. |

## Combos (per-role routing)

A combo is a model name that resolves to an ordered list of members, for example:

| Combo | Members |
|---|---|
| `Senior` | `cc/claude-opus-5-5[1m]` → `cx/gpt-6.2-sol[1m]` → `nan/deepseek-v4-pro` |
| `Junior` | `ocg/deepseek-v4.1-flash` → `nan/deepseek-v4-flash` → `nan/glm5.3-flash` |

- **Strategy per combo.** New combos use `fallback`: the first member serves, the next one only on error or quota (429, 402, unavailable).
- **Stickiness after fallback.** When a session falls back, it stays on that member until the primary's cooldown ends. The prompt cache stays warm.
- **Media-aware.** A request with images or PDFs goes to a member that can read them. `/v1/models` reports a combo's modalities as the union of its members.
- **`/v1/models` metadata.** Each combo reports `context_length` and `max_completion_tokens` (minimum across members) and the `thinking_levels` of its first member.
- **Effort clamp.** A requested reasoning level above a member's highest level is clamped to that level.
- **`[1m]` members.** The 1M-context marker works on members too. Claude members get the 1M context beta.
- **Cache TTL per member.** Set `5m` or `1h` prompt-cache TTL for each Claude member in the combo editor.

## Account strategies

Set globally in **Settings → Routing Strategy**, or per provider on the provider page:

| Strategy | Behavior |
|---|---|
| Fill first | Use accounts in priority order. |
| Round robin | Rotate accounts after N calls each. A conversation keeps its account (session affinity). |
| Reset first | Use first the account whose unused quota resets soonest, so no quota expires unused. |

Reset first ranks accounts by a waste score: remaining share of the longest quota window divided by hours until it resets. Accounts with an exhausted 5h or weekly window are skipped. The current account is kept unless another scores at least 25% higher, which keeps the prompt cache warm. Quota data comes from response headers, the usage APIs and a background read for idle accounts.

## Usage analytics

- **Overview:** totals, recent requests with cache read and write, per-provider and per-model charts.
- **Charts:** tokens by type (uncached input, cache read, cache write, output), per model, requests (ok / failed), cache hit %, cost and latency percentiles.
- **Time ranges:** Today, 24h, 48h, 72h, 7d, 14d, 30d, All, or a custom range from the calendar.
- **Details:** granularity from 1 second to 1 day, filters by provider, account, model and status, drag to zoom, breakdown tables by model, provider, account, endpoint or status, and the request list for the selected range.

## Response headers

Every chat response carries:

| Header | Value |
|---|---|
| `x-trouter-model` | The member or model that served the request, e.g. `cc/claude-opus-5-5[1m]`. |
| `x-trouter-cache-ttl` | Prompt-cache TTL in seconds (`300` or `3600`) when the provider uses prompt caching. |
| `x-trouter-account` | The account name that served the request. |
| `x-trouter-quota` | Live quota of that account: `5h=0.43@1796581800;7d=0.79@1796760000` (used fraction @ reset epoch seconds). |
| `x-trouter-upstream-request-id` | The provider's request id, for support tickets. |

Send `x-trouter-token-saver: off` to skip all token savers for one request.

## Development

```bash
npm install
cd tests && npm install
npx vitest run                              # whole suite
npx vitest run unit/quota-reset-first.test.js
npx eslint .
```

- `src/` holds the Next.js dashboard and API routes, `open-sse/` the routing and translation engine, `tests/` the Vitest suite.
- Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`open-sse/AGENTS.md`](open-sse/AGENTS.md) before larger changes.
- Combo and routing details: [`docs/FORK-COMBOS.md`](docs/FORK-COMBOS.md).
- The suite has known failures that need live credentials or a cloud worker. Compare against a baseline run instead of expecting all green.

## Support

If TRouter saves you time or tokens:

- ☕ [Ko-fi — tasarren](https://ko-fi.com/tasarren)
- 💖 [GitHub Sponsors — tasarren](https://github.com/sponsors/tasarren)
- 𝕏 [@tasarren](https://x.com/tasarren)

Bugs and ideas: [GitHub issues](https://github.com/tasarren/TRouter/issues).

## Acknowledgments

- [9Router](https://github.com/decolua/9router) by decolua and contributors — the project TRouter grew from.
- [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) — the original Go implementation that inspired 9Router.
- [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman), [Ponytail](https://github.com/DietrichGebert/ponytail) and [Headroom](https://github.com/chopratejas/headroom) — the token-saving ideas behind the token savers.

## License

MIT — see [LICENSE](LICENSE). Original 9Router code © decolua and contributors.
