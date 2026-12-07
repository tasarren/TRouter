# Running TRouter with Docker

🇺🇸 English • [🇪🇸 Español](./README.es-ES.md)

This guide explains every Docker file in this repository, every `.env` setting, and how to run, update, back up and publish TRouter.

Images are published to `ghcr.io/tasarren/trouter` for `linux/amd64` and `linux/arm64` on every release tag (`:<version>` and `:latest`).

- [Files](#files)
- [How the files fit together](#how-the-files-fit-together)
- [Start](#start)
- [Configure `.env`](#configure-env)
- [Data and backups](#data-and-backups)
- [Update](#update)
- [HTTPS and reverse proxies](#https-and-reverse-proxies)
- [Traefik add-on](#traefik-add-on)
- [Headroom add-on](#headroom-add-on)
- [Docker Swarm](#docker-swarm)
- [Use the files from your own project](#use-the-files-from-your-own-project)
- [Plain `docker run`](#plain-docker-run)
- [Build the image](#build-the-image)
- [Troubleshooting](#troubleshooting)

## Files

| File | What it is for |
|---|---|
| [`../compose.yaml`](../compose.yaml) | Image name and build settings only. It does not run anything. `docker compose -f compose.yaml build` builds the image. |
| [`compose.yaml`](compose.yaml) | **The main run file.** Includes `../compose.yaml` and adds the port, `.env`, the data volume, the restart policy and the health check. |
| [`swarm.compose.yaml`](swarm.compose.yaml) | Override for Docker Swarm: one replica, start-first rolling updates with automatic rollback, 11-minute stop grace. Use it after `compose.yaml`. |
| [`headroom.compose.yaml`](headroom.compose.yaml) | Add-on: runs the Headroom token-saving proxy next to TRouter and sets `HEADROOM_URL`. |
| [`traefik.compose.yaml`](traefik.compose.yaml) | Add-on: publishes TRouter through Traefik. Removes the host port, joins the Traefik network, and adds labels for both the Docker and the Swarm provider. |
| [`../.env.example`](../.env.example) | Template for `.env`: secrets, public URL, Compose file list and the optional settings below. |

## How the files fit together

Compose merges files from left to right. Later files change earlier ones:

```text
compose.yaml (build)  ◀── include ── docker/compose.yaml (run)
                                          + docker/swarm.compose.yaml    (Swarm only)
                                          + docker/headroom.compose.yaml (optional)
                                          + docker/traefik.compose.yaml  (optional)
```

Always list `docker/compose.yaml` first. Then `swarm.compose.yaml` if you use Swarm. Then the add-ons, in this order: headroom, traefik.

You select the files in one of two ways:

1. **`COMPOSE_FILE` in `.env`** (recommended). `.env.example` sets `COMPOSE_FILE=docker/compose.yaml`. Plain `docker compose ...` commands from the repository root then use it. Join more files with `:`:

   ```bash
   COMPOSE_FILE=docker/compose.yaml:docker/headroom.compose.yaml:docker/traefik.compose.yaml
   ```

2. **`-f` flags.** Add `--env-file .env`. Without it, Compose looks for `.env` in the folder of the first file (`docker/`), not in the repository root:

   ```bash
   docker compose --env-file .env -f docker/compose.yaml -f docker/traefik.compose.yaml up -d
   ```

## Start

```bash
git clone https://github.com/tasarren/TRouter.git trouter && cd trouter
cp .env.example .env        # change the four secrets (see below)
docker compose up -d        # pulls ghcr.io/tasarren/trouter:latest
```

Add `--build` to build the image from your checkout instead of pulling it.

Check it:

```bash
docker compose ps                             # STATUS shows (healthy)
curl -s http://localhost:20128/api/health     # {"ok":true}
docker compose logs -f trouter
```

Open http://localhost:20128/dashboard and log in with `INITIAL_PASSWORD`.

## Configure `.env`

`.env` is read when the container starts. After a change, run `docker compose up -d` again. Providers, accounts, combos, API keys and routing are set in the dashboard, not here.

### Required before you expose TRouter

| Variable | Default | What it does |
|---|---|---|
| `INITIAL_PASSWORD` | `123456` | Dashboard password until you change it in **Settings**. A remote login with the default password is refused. |
| `JWT_SECRET` | generated into the data volume | Signs the dashboard session cookie. |
| `API_KEY_SECRET` | built-in value | Signs the API keys that clients use. Changing it invalidates existing keys. |
| `MACHINE_ID_SALT` | built-in value | Part of the API key format. Changing it invalidates existing keys. |

Generate random values with `openssl rand -hex 32`.

### Compose settings

| Variable | Default | What it does |
|---|---|---|
| `COMPOSE_FILE` | `docker/compose.yaml` | Files that `docker compose` uses, joined with `:`. |
| `TROUTER_VERSION` | `latest` | Image tag, for example `0.1.0`. Pin it on servers. |
| `TROUTER_PORT` | `20128` | Host port. Ignored with the Traefik add-on. |
| `TRAEFIK_HOST` | required with Traefik | Public host name, for example `trouter.example.com`. |
| `TRAEFIK_NETWORK` | `traefik` | External network that Traefik watches. |
| `TRAEFIK_ENTRYPOINT` | `websecure` | Traefik HTTPS entrypoint. |
| `TRAEFIK_CERTRESOLVER` | `letsencrypt` | Traefik certificate resolver. |
| `HEADROOM_IMAGE` | `ghcr.io/headroomlabs-ai/headroom:latest` | Headroom image for the Headroom add-on. |

### Server settings

| Variable | Default | What it does |
|---|---|---|
| `BASE_URL`, `NEXT_PUBLIC_BASE_URL` | `http://localhost:20128` | Public URL. Shown in the dashboard and in generated client configs. |
| `AUTH_COOKIE_SECURE` | `false` | Set `true` when TRouter is served over HTTPS. |
| `ENABLE_REQUEST_LOGS` | `false` | Full request and response dumps on disk. They grow fast: use them for local debugging only. |
| `OBSERVABILITY_ENABLED` | `true` | Keeps recent request details for **Usage → Details**. |
| `TZ` | container time zone (UTC) | Day boundaries for usage totals, for example `Europe/Madrid`. |
| `STREAM_FIRST_CHUNK_TIMEOUT_MS` | `200000` | Wait for the first token. Raise it for slow reasoning models. |
| `STREAM_STALL_TIMEOUT_MS` | `360000` | Wait between tokens. |
| `HTTPS_PROXY`, `NO_PROXY` | none | Outbound proxy for provider calls. Per-account proxies are in **Proxy Pools**. |
| `HEADROOM_URL` | `http://localhost:8787` | Headroom URL. The Headroom add-on sets it for you. |
| `SEARXNG_URL` | none | SearXNG endpoint for the built-in web search provider. |
| `DATA_DIR` | `/app/data` | Where the database lives. Set by `docker/compose.yaml`; do not change it. |

> **Security:** change the four secrets before TRouter is reachable from another machine. In the dashboard, check that **Endpoint & Key → Require API key** is on (it is on by default). Without it, anyone who reaches the URL can use your accounts.

## Data and backups

All state lives in the `trouter-data` volume, mounted at `/app/data`:

```text
/app/data/
├── db/data.sqlite      # accounts, OAuth tokens, API keys, settings, usage
├── db/backups/         # automatic copies before schema changes
└── jwt-secret          # only when JWT_SECRET is not set
```

> **Security:** the database holds your OAuth tokens and provider API keys. Protect the volume and every backup like a password file.

Stop TRouter before archiving the volume. Copying a live SQLite database and its journal separately can produce an inconsistent backup.

```bash
docker compose stop trouter
umask 077
docker run --rm -v trouter-data:/data:ro alpine tar czf - -C /data . \
  > "trouter-data-$(date +%F).tgz"
docker compose start trouter
```

Restore:

1. Stop TRouter: `docker compose down`.
2. Extract the archive into an **empty** volume. Keep the existing volume as a rollback copy; do not overwrite a database or leave stale SQLite journal files beside it. Point your Compose override at the new volume before starting.
   `docker run --rm -i -v trouter-restored-data:/data alpine tar xzf - -C /data < trouter-data-YYYY-MM-DD.tgz`
3. Start TRouter: `docker compose up -d`.

## Update

```bash
git pull                                       # new compose files and docs
docker compose pull && docker compose up -d
```

If you build from source, run `docker compose up -d --build` after `git pull`. Schema migrations run at startup and save a backup to `db/backups/` first.

## HTTPS and reverse proxies

Set in `.env`:

```bash
BASE_URL=https://trouter.example.com
NEXT_PUBLIC_BASE_URL=https://trouter.example.com
AUTH_COOKIE_SECURE=true
```

Proxy settings that matter:

- **Long timeouts.** Streams of reasoning models can run for many minutes. Allow at least 10 minutes of read time.
- **No buffering.** Responses are Server-Sent Events.
- **No public port.** If only the proxy must reach TRouter, do not publish port 20128 (the Traefik add-on removes it).
- **Client IP.** TRouter takes the client IP from the TCP connection. It trusts `X-Forwarded-For` only from a loopback proxy.

## Traefik add-on

`traefik.compose.yaml` joins TRouter to your Traefik network, removes the host port, and adds the router labels. It sets `labels` for the Traefik Docker provider and `deploy.labels` for the Swarm provider, so the same file works for both.

1. Set `TRAEFIK_HOST` in `.env` (and the other `TRAEFIK_*` values if yours differ).
2. Add the file to `COMPOSE_FILE`:

   ```bash
   COMPOSE_FILE=docker/compose.yaml:docker/traefik.compose.yaml
   ```

3. Run `docker compose up -d`.

To add middlewares (security headers, IP allowlist), add more labels in your own override file after `traefik.compose.yaml`.

## Headroom add-on

Headroom is an optional token-saving proxy that runs next to TRouter.

1. Add the file to `COMPOSE_FILE` (before traefik if you use both):

   ```bash
   COMPOSE_FILE=docker/compose.yaml:docker/headroom.compose.yaml
   ```

2. Run `docker compose up -d`.
3. In the dashboard, open **Token Saver → Headroom**, check that the URL is `http://headroom:8787`, and turn it on.

## Docker Swarm

`docker stack deploy` does not read `include` or `name`. Render the files with Compose and pipe the result:

```bash
docker compose --env-file .env \
  -f docker/compose.yaml -f docker/swarm.compose.yaml -f docker/traefik.compose.yaml config \
  | sed '/^name:/d' | docker stack deploy --detach=false -c - trouter
```

- **Do not save the rendered file.** It contains the values from `.env`, including secrets.
- **One replica only.** The SQLite database is in a local volume. On a swarm with more than one node, pin the service to the node that has the volume with `deploy.placement.constraints` in your own override file.
- **Updates** are start-first with automatic rollback. `stop_grace_period` is 11 minutes so that long streams can finish.
- **No builds.** Swarm does not build images. Use the published image, or build and push your own first.

## Use the files from your own project

If you keep your own Compose project (for example with other services), include the TRouter files and override only what differs. Put the TRouter checkout in a subfolder, here `trouter/`:

```yaml
# my-project/trouter.compose.yaml
include:
  - trouter/docker/compose.yaml
services:
  trouter:
    env_file: !override
      - ./secrets/trouter.env     # your own secrets file
    ports: !reset []              # behind your own proxy
    networks: [proxy]
volumes:
  trouter-data: !override
    name: my-project_trouter-data # keep an existing volume
networks:
  proxy:
    external: true
```

For Swarm, pass the shared Swarm override as a second `-f` file, then pass your own placement and resource overrides last. Check the rendered result without printing environment values:

```bash
docker compose -f trouter.compose.yaml -f trouter/docker/swarm.compose.yaml \
  -f trouter.swarm.yaml config --quiet
```

## Plain `docker run`

```bash
docker run -d --name trouter --restart unless-stopped -p 20128:20128 \
  --env-file .env -e DATA_DIR=/app/data -v trouter-data:/app/data \
  ghcr.io/tasarren/trouter:latest
```

## Build the image

```bash
docker compose -f compose.yaml build
APP_VERSION=0.1.0 docker compose -f compose.yaml build
```

| Build arg | Default | Use |
|---|---|---|
| `NODE_IMAGE` | `node:22.23.4-alpine` | Base image. |
| `APP_VERSION` | `unknown` | Version label on the image. |
| `ALPINE_MIRROR` | `dl-cdn.alpinelinux.org` | Regional Alpine mirror. |
| `NPM_REGISTRY` | `https://registry.npmjs.org/` | Regional npm registry. |

The image runs as user `node`, includes `ffmpeg` for speech-to-text, and exposes port `20128`.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `required variable TRAEFIK_HOST is missing` | Compose did not read `.env`. Use `COMPOSE_FILE` in `.env`, or add `--env-file .env` to your `-f` command. |
| Login says the password must be changed | You log in from another machine with the default password. Set `INITIAL_PASSWORD` in `.env` and restart. |
| Login works, then you are logged out at once | `AUTH_COOKIE_SECURE=true` over plain HTTP. Use HTTPS or set it to `false`. |
| Long answers stop after a few minutes | The reverse proxy timeout is too short, or it buffers responses. See [HTTPS and reverse proxies](#https-and-reverse-proxies). |
| Clients get `401` | The client sends no TRouter API key, or a key from another installation (`API_KEY_SECRET` or `MACHINE_ID_SALT` changed). |
| Disk fills up | `ENABLE_REQUEST_LOGS=true`. Set it to `false`. |
