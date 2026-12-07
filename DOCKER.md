# TRouter with Docker

TRouter ships a `Dockerfile` and a `docker-compose.yml`. There is no published TRouter image yet: you build it from this repository.

## Start

```bash
git clone https://github.com/tasarren/TRouter.git trouter && cd trouter
cp .env.example .env        # change INITIAL_PASSWORD, JWT_SECRET, API_KEY_SECRET, MACHINE_ID_SALT
docker compose up -d        # or: docker compose up -d --build
```

Open http://localhost:20128/dashboard and log in with `INITIAL_PASSWORD`.

Check it:

```bash
docker compose ps                     # STATUS shows (healthy)
curl -s http://localhost:20128/api/health   # {"ok":true}
docker compose logs -f trouter
```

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
git pull                    # new compose file and docs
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
- Remove the `ports:` mapping from the compose file if only the proxy should reach TRouter.
- TRouter takes the client IP from the TCP connection. It trusts `X-Forwarded-For` only from a loopback proxy.

Example Traefik labels:

```yaml
    labels:
      traefik.enable: "true"
      traefik.http.routers.trouter.rule: Host(`trouter.example.com`)
      traefik.http.routers.trouter.entrypoints: websecure
      traefik.http.routers.trouter.tls: "true"
      traefik.http.services.trouter.loadbalancer.server.port: "20128"
```

## Headroom (optional)

Headroom is an extra token-saving proxy. Start it with the compose profile:

```bash
docker compose --profile headroom up -d
```

Then in the dashboard open **Token Saver → Headroom**, check that the URL is `http://headroom:8787`, and turn it on.

## Plain `docker run`

```bash
docker run -d --name trouter --restart unless-stopped -p 20128:20128 \
  --env-file .env -e DATA_DIR=/app/data -v trouter-data:/app/data ghcr.io/tasarren/trouter:latest
```

Images are published to `ghcr.io/tasarren/trouter` for `linux/amd64` and `linux/arm64` on every `v*` tag (`:<version>` and `:latest`). To build your own: `docker build -t trouter:local .`

## Build options

| Build arg | Default | Use |
|---|---|---|
| `NODE_IMAGE` | `node:22.23.4-alpine` | Base image. |
| `APP_VERSION` | `unknown` | Version label on the image. |
| `ALPINE_MIRROR` | `dl-cdn.alpinelinux.org` | Regional Alpine mirror. |
| `NPM_REGISTRY` | `https://registry.npmjs.org/` | Regional npm registry. |

The image runs as user `node`, includes `ffmpeg` for speech-to-text, and exposes port `20128`.
