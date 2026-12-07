# TRouter con Docker

[🇺🇸 English](./README.md) • 🇪🇸 Español

Aquí tienes todo lo de Docker: para qué sirve cada fichero, cada variable del `.env` y cómo arrancar, actualizar, hacer backups y publicar TRouter.

Las imágenes se publican en `ghcr.io/tasarren/trouter` para `linux/amd64` y `linux/arm64` con cada release (`:<versión>` y `:latest`).

- [Ficheros](#ficheros)
- [Cómo encajan](#cómo-encajan)
- [Arrancar](#arrancar)
- [Configurar el `.env`](#configurar-el-env)
- [Datos y backups](#datos-y-backups)
- [Actualizar](#actualizar)
- [HTTPS y reverse proxies](#https-y-reverse-proxies)
- [Add-on de Traefik](#add-on-de-traefik)
- [Add-on de Headroom](#add-on-de-headroom)
- [Docker Swarm](#docker-swarm)
- [Usarlo desde tu propio proyecto](#usarlo-desde-tu-propio-proyecto)
- [`docker run` a pelo](#docker-run-a-pelo)
- [Construir la imagen](#construir-la-imagen)
- [Problemas típicos](#problemas-típicos)

## Ficheros

| Fichero | Para qué sirve |
|---|---|
| [`../compose.yaml`](../compose.yaml) | Solo el nombre de la imagen y el build. No arranca nada. `docker compose -f compose.yaml build` construye la imagen. |
| [`compose.yaml`](compose.yaml) | **El fichero principal para arrancar.** Incluye `../compose.yaml` y añade el puerto, el `.env`, el volumen de datos, el restart y el healthcheck. |
| [`swarm.compose.yaml`](swarm.compose.yaml) | Override para Docker Swarm: una réplica, updates start-first con rollback automático y 11 minutos de stop grace. Va después de `compose.yaml`. |
| [`headroom.compose.yaml`](headroom.compose.yaml) | Add-on: levanta el proxy de Headroom (ahorro de tokens) al lado de TRouter y pone `HEADROOM_URL`. |
| [`traefik.compose.yaml`](traefik.compose.yaml) | Add-on: publica TRouter con Traefik. Quita el puerto del host, se mete en la red de Traefik y pone labels para el provider de Docker y el de Swarm. |
| [`../.env.example`](../.env.example) | Plantilla del `.env`: secretos, URL pública, lista de ficheros de Compose y los ajustes opcionales de abajo. |

## Cómo encajan

Compose junta los ficheros de izquierda a derecha. Los de después cambian a los de antes:

```text
compose.yaml (build)  ◀── include ── docker/compose.yaml (arranque)
                                          + docker/swarm.compose.yaml    (solo Swarm)
                                          + docker/headroom.compose.yaml (opcional)
                                          + docker/traefik.compose.yaml  (opcional)
```

Pon siempre `docker/compose.yaml` primero. Luego `swarm.compose.yaml` si usas Swarm. Luego los add-ons, en este orden: headroom, traefik.

Puedes elegir los ficheros de dos formas:

1. **`COMPOSE_FILE` en el `.env`** (lo recomendado). `.env.example` ya trae `COMPOSE_FILE=docker/compose.yaml`, así que cualquier `docker compose ...` desde la raíz del repo lo usa. Para añadir más, sepáralos con `:`:

   ```bash
   COMPOSE_FILE=docker/compose.yaml:docker/headroom.compose.yaml:docker/traefik.compose.yaml
   ```

2. **Con `-f`.** Añade `--env-file .env`. Si no, Compose busca el `.env` en la carpeta del primer fichero (`docker/`), no en la raíz del repo:

   ```bash
   docker compose --env-file .env -f docker/compose.yaml -f docker/traefik.compose.yaml up -d
   ```

## Arrancar

```bash
git clone https://github.com/tasarren/TRouter.git trouter && cd trouter
cp .env.example .env        # cambia los cuatro secretos (mira abajo)
docker compose up -d        # se baja ghcr.io/tasarren/trouter:latest
```

Si prefieres construir la imagen desde tu copia del repo, añade `--build`.

Comprueba que va:

```bash
docker compose ps                             # STATUS pone (healthy)
curl -s http://localhost:20128/api/health     # {"ok":true}
docker compose logs -f trouter
```

Abre http://localhost:20128/dashboard y entra con tu `INITIAL_PASSWORD`.

## Configurar el `.env`

El `.env` se lee al arrancar el contenedor. Si cambias algo, vuelve a lanzar `docker compose up -d`. Los providers, cuentas, combos, API keys y el routing se configuran en el dashboard, no aquí.

### Obligatorio antes de exponer TRouter

| Variable | Por defecto | Qué hace |
|---|---|---|
| `INITIAL_PASSWORD` | `123456` | Contraseña del dashboard hasta que la cambies en **Settings**. Si entras desde otra máquina con la de por defecto, no te deja. |
| `JWT_SECRET` | se genera en el volumen | Firma la cookie de sesión del dashboard. |
| `API_KEY_SECRET` | valor interno | Firma las API keys de los clientes. Si lo cambias, las keys que tengas dejan de valer. |
| `MACHINE_ID_SALT` | valor interno | Forma parte del formato de las API keys. Si lo cambias, las keys que tengas dejan de valer. |

Para sacar valores aleatorios: `openssl rand -hex 32`.

### Ajustes de Compose

| Variable | Por defecto | Qué hace |
|---|---|---|
| `COMPOSE_FILE` | `docker/compose.yaml` | Ficheros que usa `docker compose`, separados por `:`. |
| `TROUTER_VERSION` | `latest` | Tag de la imagen, por ejemplo `0.1.0`. En un servidor, fíjalo. |
| `TROUTER_PORT` | `20128` | Puerto del host. Con el add-on de Traefik no se usa. |
| `TRAEFIK_HOST` | obligatorio con Traefik | Dominio público, por ejemplo `trouter.example.com`. |
| `TRAEFIK_NETWORK` | `traefik` | Red externa que vigila Traefik. |
| `TRAEFIK_ENTRYPOINT` | `websecure` | Entrypoint HTTPS de Traefik. |
| `TRAEFIK_CERTRESOLVER` | `letsencrypt` | Cert resolver de Traefik. |
| `HEADROOM_IMAGE` | `ghcr.io/headroomlabs-ai/headroom:latest` | Imagen de Headroom para su add-on. |

### Ajustes del servidor

| Variable | Por defecto | Qué hace |
|---|---|---|
| `BASE_URL`, `NEXT_PUBLIC_BASE_URL` | `http://localhost:20128` | URL pública. Sale en el dashboard y en las configs que genera para los clientes. |
| `AUTH_COOKIE_SECURE` | `false` | Ponlo a `true` si sirves TRouter por HTTPS. |
| `ENABLE_REQUEST_LOGS` | `false` | Guarda en disco cada request y respuesta enteras. Se come el disco: solo para depurar en local. |
| `OBSERVABILITY_ENABLED` | `true` | Guarda el detalle de las últimas requests para **Usage → Details**. |
| `TZ` | la del contenedor (UTC) | Dónde empieza y acaba cada día en las stats, por ejemplo `Europe/Madrid`. |
| `STREAM_FIRST_CHUNK_TIMEOUT_MS` | `200000` | Cuánto espera al primer token. Súbelo para modelos de razonamiento lentos. |
| `STREAM_STALL_TIMEOUT_MS` | `360000` | Cuánto espera entre tokens. |
| `HTTPS_PROXY`, `NO_PROXY` | nada | Proxy de salida para llamar a los providers. Los proxies por cuenta están en **Proxy Pools**. |
| `HEADROOM_URL` | `http://localhost:8787` | URL de Headroom. El add-on la pone solo. |
| `SEARXNG_URL` | nada | Endpoint de SearXNG para el provider de búsqueda web. |
| `DATA_DIR` | `/app/data` | Dónde está la base de datos. Lo pone `docker/compose.yaml`; no lo toques. |

> **Seguridad:** cambia los cuatro secretos antes de que TRouter se pueda alcanzar desde otra máquina. En el dashboard, comprueba que **Endpoint & Key → Require API key** está activado (viene activado). Si no, cualquiera que llegue a la URL puede tirar de tus cuentas.

## Datos y backups

Todo se guarda en el volumen `trouter-data`, montado en `/app/data`:

```text
/app/data/
├── db/data.sqlite      # cuentas, tokens OAuth, API keys, ajustes, uso
├── db/backups/         # copias automáticas antes de cada cambio de esquema
└── jwt-secret          # solo si no pones JWT_SECRET
```

> **Seguridad:** la base de datos lleva tus tokens OAuth y las API keys de los providers. Trata el volumen y cada backup como un fichero de contraseñas.

Para TRouter antes de hacer el backup del volumen. Si copias por separado la base de datos SQLite y su journal mientras se está usando, el backup puede quedar inconsistente.

```bash
docker compose stop trouter
umask 077
docker run --rm -v trouter-data:/data:ro alpine tar czf - -C /data . \
  > "trouter-data-$(date +%F).tgz"
docker compose start trouter
```

Para restaurar:

1. Para TRouter: `docker compose down`.
2. Descomprime el backup en un volumen **vacío**. Conserva el anterior por si tienes que dar marcha atrás: no sobrescribas la base de datos ni dejes sus journals viejos junto a la copia. Apunta tu override de Compose al volumen nuevo antes de arrancar.
   `docker run --rm -i -v trouter-restored-data:/data alpine tar xzf - -C /data < trouter-data-AAAA-MM-DD.tgz`
3. Arráncalo: `docker compose up -d`.

## Actualizar

```bash
git pull                                       # ficheros de Compose y docs nuevos
docker compose pull && docker compose up -d
```

Si construyes desde el código, usa `docker compose up -d --build` después del `git pull`. Las migraciones del esquema se ejecutan al arrancar y antes guardan un backup en `db/backups/`.

## HTTPS y reverse proxies

En el `.env`:

```bash
BASE_URL=https://trouter.example.com
NEXT_PUBLIC_BASE_URL=https://trouter.example.com
AUTH_COOKIE_SECURE=true
```

Lo que importa en el proxy:

- **Timeouts largos.** Un modelo de razonamiento puede estar streameando varios minutos. Deja al menos 10 minutos de lectura.
- **Sin buffering.** Las respuestas son Server-Sent Events.
- **Sin puerto público.** Si solo el proxy tiene que llegar a TRouter, no publiques el 20128 (el add-on de Traefik ya lo quita).
- **IP del cliente.** TRouter coge la IP de la conexión TCP. Solo se fía de `X-Forwarded-For` si el proxy está en loopback.

## Add-on de Traefik

`traefik.compose.yaml` mete a TRouter en tu red de Traefik, quita el puerto del host y añade las labels del router. Pone `labels` para el provider de Docker y `deploy.labels` para el de Swarm, así que el mismo fichero vale para los dos.

1. Pon `TRAEFIK_HOST` en el `.env` (y el resto de `TRAEFIK_*` si los tuyos son distintos).
2. Añade el fichero a `COMPOSE_FILE`:

   ```bash
   COMPOSE_FILE=docker/compose.yaml:docker/traefik.compose.yaml
   ```

3. `docker compose up -d`.

Para middlewares (cabeceras de seguridad, allowlist de IPs), añade más labels en tu propio override después de `traefik.compose.yaml`.

## Add-on de Headroom

Headroom es un proxy opcional para ahorrar tokens que corre al lado de TRouter.

1. Añade el fichero a `COMPOSE_FILE` (antes de traefik si usas los dos):

   ```bash
   COMPOSE_FILE=docker/compose.yaml:docker/headroom.compose.yaml
   ```

2. `docker compose up -d`.
3. En el dashboard, ve a **Token Saver → Headroom**, comprueba que la URL es `http://headroom:8787` y actívalo.

## Docker Swarm

`docker stack deploy` no entiende `include` ni `name`. Renderiza los ficheros con Compose y pásale el resultado por pipe:

```bash
docker compose --env-file .env \
  -f docker/compose.yaml -f docker/swarm.compose.yaml -f docker/traefik.compose.yaml config \
  | sed '/^name:/d' | docker stack deploy --detach=false -c - trouter
```

- **No guardes el renderizado en un fichero.** Lleva los valores del `.env`, secretos incluidos.
- **Una sola réplica.** La base de datos SQLite está en un volumen local. Si tu swarm tiene varios nodos, fija el servicio al nodo del volumen con `deploy.placement.constraints` en tu propio override.
- **Updates** start-first con rollback automático. El `stop_grace_period` es de 11 minutos para que los streams largos terminen.
- **Sin builds.** Swarm no construye imágenes. Usa la publicada, o construye y sube la tuya antes.

## Usarlo desde tu propio proyecto

Si ya tienes tu propio proyecto de Compose (con más servicios, por ejemplo), incluye los ficheros de TRouter y cambia solo lo que necesites. Pon el repo de TRouter en una subcarpeta, aquí `trouter/`:

```yaml
# mi-proyecto/trouter.compose.yaml
include:
  - trouter/docker/compose.yaml
services:
  trouter:
    env_file: !override
      - ./secrets/trouter.env     # tu propio fichero de secretos
    ports: !reset []              # detrás de tu propio proxy
    networks: [proxy]
volumes:
  trouter-data: !override
    name: mi-proyecto_trouter-data # para reusar un volumen que ya tengas
networks:
  proxy:
    external: true
```

Para Swarm, pasa el override compartido como segundo fichero `-f` y deja para el final tu override con las restricciones de placement y los recursos. Valida el resultado sin mostrar los valores de entorno:

```bash
docker compose -f trouter.compose.yaml -f trouter/docker/swarm.compose.yaml \
  -f trouter.swarm.yaml config --quiet
```

## `docker run` a pelo

```bash
docker run -d --name trouter --restart unless-stopped -p 20128:20128 \
  --env-file .env -e DATA_DIR=/app/data -v trouter-data:/app/data \
  ghcr.io/tasarren/trouter:latest
```

## Construir la imagen

```bash
docker compose -f compose.yaml build
APP_VERSION=0.1.0 docker compose -f compose.yaml build
```

| Build arg | Por defecto | Para qué |
|---|---|---|
| `NODE_IMAGE` | `node:22.23.4-alpine` | Imagen base. |
| `APP_VERSION` | `unknown` | Label de versión de la imagen. |
| `ALPINE_MIRROR` | `dl-cdn.alpinelinux.org` | Mirror de Alpine más cercano. |
| `NPM_REGISTRY` | `https://registry.npmjs.org/` | Registry de npm más cercano. |

La imagen corre como el usuario `node`, trae `ffmpeg` para speech-to-text y expone el puerto `20128`.

## Problemas típicos

| Qué pasa | Por qué y cómo arreglarlo |
|---|---|
| `required variable TRAEFIK_HOST is missing` | Compose no ha leído el `.env`. Usa `COMPOSE_FILE` en el `.env`, o añade `--env-file .env` a tu comando con `-f`. |
| El login dice que tienes que cambiar la contraseña | Entras desde otra máquina con la contraseña por defecto. Pon `INITIAL_PASSWORD` en el `.env` y reinicia. |
| Entras y te echa enseguida | `AUTH_COOKIE_SECURE=true` con HTTP normal. Usa HTTPS o ponlo a `false`. |
| Las respuestas largas se cortan a los pocos minutos | El timeout del reverse proxy es corto, o está haciendo buffering. Mira [HTTPS y reverse proxies](#https-y-reverse-proxies). |
| Los clientes reciben `401` | El cliente no manda API key de TRouter, o manda una de otra instalación (cambió `API_KEY_SECRET` o `MACHINE_ID_SALT`). |
| Se llena el disco | `ENABLE_REQUEST_LOGS=true`. Ponlo a `false`. |
