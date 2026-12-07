# TRouter with Docker

Images are published to `ghcr.io/tasarren/trouter` for `linux/amd64` and `linux/arm64` on every `v*` tag (`:<version>` and `:latest`).

## Compose files

| File | Use |
|---|---|
| `compose.yaml` | Image name and build only. `docker compose -f compose.yaml build` builds the image. |
| `docker/compose.yaml` | Runs TRouter with Docker Compose. Includes `compose.yaml`. |
| `docker/swarm.compose.yaml` | Runs TRouter as a Docker Swarm stack. Includes `docker/compose.yaml`. |
| `docker/headroom.compose.yaml` | Add-on: Headroom token saver next to TRouter. |
| `docker/traefik.compose.yaml` | Add-on: publishes TRouter through Traefik, labels for Compose and Swarm. |

Put add-ons after the main file, in this order: headroom, then traefik. `.env.example` sets `COMPOSE_FILE=docker/compose.yaml`, so plain `docker compose` commands from the repository root use it. To add add-ons, extend that line, for example:

```bash
COMPOSE_FILE=docker/compose.yaml:docker/headroom.compose.yaml:docker/traefik.compose.yaml
```

## Start

```bash
git clone https://github.com/tasarren/TRouter.git trouter && cd trouter
cp .env.example .env        # change INITIAL_PASSWORD, JWT_SECRET, API_KEY_SECRET, MACHINE_ID_SALT
docker compose up -d        # pulls the image; add --build to build from this checkout
```

Open http://localhost:20128/dashboard and log in with `INITIAL_PASSWORD`.

Check it:

```bash
docker compose ps                     # STATUS shows (healthy)
curl -s http://localhost:20128/api/health   # {"ok":true}
docker compose logs -f trouter
```

Settings in `.env` for the compose files: `TROUTER_VERSION` (image tag, default `latest`), `TROUTER_PORT` (host port, default `20128`).

## Data

All state lives in the `trouter-data` volume, mounted at `/app/data`:

```text
/app/data/
├── db/data.sqlite      # accounts, OAuth tokens, API keys, settings, usage
├── db/backups/         # automatic copies before schema changes
└── jwt-secret          # only when JWT_SECRET is not set
```

> **Security:** the database holds your OAuth tokens and provider API keys. Protect the volume and every backup like a password file.

Back up while TRouter runs:

```bash
docker run --rm -v trouter-data:/data -v "$PWD":/out alpine \
  tar czf /out/trouter-data-$(date +%F).tgz -C /data .
```

Restore: stop TRouter, extract the archive into the volume, start TRouter.

## Update

```bash
git pull                    # new compose files and docs
docker compose pull && docker compose up -d
```

If you build from source, use `docker compose up -d --build` after `git pull`.

Schema migrations run at startup and write a backup to `db/backups/` first.

## Behind a reverse proxy (HTTPS)

Set in `.env`:

```bash
BASE_URL=https://trouter.example.com
NEXT_PUBLIC_BASE_URL=https://trouter.example.com
AUTH_COOKIE_SECURE=true
```

Then turn on **Endpoint & Key → Require API key** in the dashboard. Without it, anyone who reaches the URL can use your accounts.

Proxy settings that matter:

- Long timeouts: streams of reasoning models can run for many minutes. Allow at least 10 minutes of read time and do not buffer responses (Server-Sent Events).
- Do not publish port 20128 if only the proxy should reach TRouter.
- TRouter takes the client IP from the TCP connection. It trusts `X-Forwarded-For` only from a loopback proxy.

### Traefik

`docker/traefik.compose.yaml` joins TRouter to your Traefik network, removes the host port, and adds the router labels. Set in `.env`:

| Variable | Default | Use |
|---|---|---|
| `TRAEFIK_HOST` | required | Public host name, for example `trouter.example.com`. |
| `TRAEFIK_NETWORK` | `traefik` | External network that Traefik watches. |
| `TRAEFIK_ENTRYPOINT` | `websecure` | HTTPS entrypoint. |
| `TRAEFIK_CERTRESOLVER` | `letsencrypt` | Certificate resolver. |

```bash
docker compose -f docker/compose.yaml -f docker/traefik.compose.yaml up -d
```

The file sets `labels` for the Traefik Docker provider and `deploy.labels` for the Swarm provider. Add middlewares (headers, IP allowlist) with more labels in your own override file.

## Headroom (optional)

Headroom is an extra token-saving proxy:

```bash
docker compose -f docker/compose.yaml -f docker/headroom.compose.yaml up -d
```

Then in the dashboard open **Token Saver → Headroom**, check that the URL is `http://headroom:8787`, and turn it on. `HEADROOM_IMAGE` selects another Headroom image.

## Docker Swarm

`docker stack deploy` does not read `include`, so render the files with Compose first and pipe the result:

```bash
docker compose -f docker/swarm.compose.yaml -f docker/traefik.compose.yaml config \
  | sed '/^name:/d' | docker stack deploy --detach=false -c - trouter
```

- The rendered config contains the values from `.env`. Pipe it. Do not save it to a file.
- One replica only: the SQLite database is in a local volume. Pin the service to the node that has the volume (`deploy.placement.constraints`) in your own override file if the swarm has more than one node.
- Updates are start-first with automatic rollback. `stop_grace_period` is 11 minutes so that long streams can finish.
- Swarm does not build images. Use the published image, or build and push your own first.

## Plain `docker run`

```bash
docker run -d --name trouter --restart unless-stopped -p 20128:20128 \
  --env-file .env -e DATA_DIR=/app/data -v trouter-data:/app/data ghcr.io/tasarren/trouter:latest
```

## Build options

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
