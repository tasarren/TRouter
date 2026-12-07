<div align="center">
  <img src="../images/9router.png?1" alt="Panel de TRouter" width="800"/>

  # TRouter

  **Un solo endpoint compatible con OpenAI para todas tus suscripciones de IA, API keys y planes gratis.**
  Reparte las cuentas según la cuota, monta combos de modelos por rol, controla la caché de prompts y mira las stats de uso al detalle.

  [![Ko-fi](https://img.shields.io/badge/Ko--fi-tasarren-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/tasarren)
  [![X](https://img.shields.io/badge/X-@tasarren-000000?logo=x&logoColor=white)](https://x.com/tasarren)
  [![GitHub Sponsors](https://img.shields.io/badge/Sponsor-tasarren-EA4AAA?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/tasarren)
  [![Stars](https://img.shields.io/github/stars/tasarren/TRouter?style=flat&logo=github)](https://github.com/tasarren/TRouter/stargazers)
  [![Licencia: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../LICENSE)
  [![Node](https://img.shields.io/badge/node-22.23-339933?logo=node.js&logoColor=white)](../.nvmrc)

  [🇺🇸 English](../README.md) • 🇪🇸 Español

  [Cómo empezar](#cómo-empezar) • [Configuración](#configuración) • [Qué trae](#qué-trae) • [Combos](#combos) • [Cuentas](#cuentas) • [Stats de uso](#stats-de-uso) • [Cabeceras](#cabeceras) • [Desarrollo](#desarrollo)
</div>

---

## Qué es

TRouter es un proxy para IA self-hosted, con su propio panel web. Apuntas Claude Code, Codex, OpenCode, Cursor, Cline o cualquier cliente compatible con OpenAI a una sola URL y TRouter se encarga del resto: elige proveedor, cuenta y modelo, traduce el formato de la petición y te devuelve la respuesta en streaming.

```
Cliente (Claude Code, Codex, OpenCode, Cursor, ...)
        │  http://tu-servidor:20128/v1
        ▼
TRouter ── combo ── proveedor ── cuenta ──▶ Claude, Codex, NaN, OpenCode Go, Gemini, Antigravity, ...
        │  traduce formatos (OpenAI ⇄ Claude ⇄ Gemini ⇄ Responses)
        │  ahorra tokens (RTK, Caveman, Ponytail, Headroom)
        └─ apunta uso, cuota y latencia de cada petición
```

Empezó como fork de [9Router](https://github.com/decolua/9router) y ya va por libre. Algunos nombres internos (`9router-app`, `~/.9router`) siguen ahí para no romper instalaciones antiguas.

## Cómo empezar

Solo te hace falta Docker con Compose:

```bash
git clone https://github.com/tasarren/TRouter.git trouter && cd trouter
cp .env.example .env        # cambia los cuatro secretos de arriba
docker compose up -d        # se baja ghcr.io/tasarren/trouter:latest
```

¿Prefieres compilarlo tú? `docker compose up -d --build`. Si quieres quedarte en una versión concreta, pon `TROUTER_VERSION=0.1.0` en el `.env`. El `.env` ya le dice a Compose que use `docker/compose.yaml`, y en `docker/` tienes también lo de Headroom, Traefik y Swarm.

Entra en http://localhost:20128/dashboard con tu `INITIAL_PASSWORD`. Los datos van al volumen `trouter-data`. Para actualizar, hacer backups, poner HTTPS, montarlo con Traefik o en Swarm, o usar Headroom, échale un ojo a [DOCKER.md](../DOCKER.md).

### Primeros pasos en el panel

1. **Providers**: conecta tus cuentas (login con OAuth o API key).
2. **Endpoint & Key**: crea una API key y activa **Require API key**.
3. **Combo & Vision Adapter** (opcional): junta varios modelos en un combo, por ejemplo `Senior`.
4. **Settings → Routing Strategy** (opcional): decide cómo se reparten las cuentas.

### Conecta tu cliente

Te vale cualquier cliente compatible con OpenAI:

| Ajuste | Valor |
|---|---|
| Base URL | `http://localhost:20128/v1` |
| API key | la que has creado en **Endpoint & Key** |
| Modelo | `proveedor/modelo` (p. ej. `cc/claude-sonnet-5-5` o `cx/gpt-6.1-terra`) o el nombre de un combo (p. ej. `Senior`) |

Por ejemplo:

```bash
# Claude Code
export ANTHROPIC_BASE_URL=http://localhost:20128/v1
export ANTHROPIC_AUTH_TOKEN=<tu API key de TRouter>

# Codex, OpenCode y demás clientes OpenAI
export OPENAI_BASE_URL=http://localhost:20128/v1
export OPENAI_API_KEY=<tu API key de TRouter>

# Para comprobar que va
curl http://localhost:20128/v1/models -H "Authorization: Bearer <tu API key de TRouter>"
```

En **CLI Tools** tienes la config de Claude Code, Codex, OpenCode, Cline, Kilo, Droid y alguno más lista con un clic.

## Configuración

La config sale de dos sitios:

- **`.env`**: secretos y ajustes del servidor. Se leen al arrancar, así que reinicia después de tocarlos (`docker compose up -d`).
- **El panel**: proveedores, cuentas, combos, API keys y enrutado. Se guarda en la base de datos y se aplica al momento.

| Variable | Por defecto | Para qué sirve |
|---|---|---|
| `INITIAL_PASSWORD` | `123456` | Contraseña del panel hasta que la cambies en Settings. |
| `JWT_SECRET` | se genera en el volumen | Firma la cookie de sesión del panel. |
| `API_KEY_SECRET` | valor interno | Firma las API keys de los clientes. Si lo cambias, las keys que ya tienes dejan de funcionar. |
| `MACHINE_ID_SALT` | valor interno | Va dentro del formato de las keys. Igual que antes: si lo cambias, adiós a las keys actuales. |
| `BASE_URL`, `NEXT_PUBLIC_BASE_URL` | `http://localhost:20128` | La URL pública que enseña el panel y que se mete en las configs que genera. |
| `AUTH_COOKIE_SECURE` | `false` | Ponlo a `true` si lo tienes detrás de HTTPS. |
| `ENABLE_REQUEST_LOGS` | `false` | Guarda en disco cada petición entera. Se come el disco: úsalo solo para depurar en local. |
| `OBSERVABILITY_ENABLED` | `true` | Guarda el detalle de las últimas peticiones para **Usage → Details**. |
| `TZ` | la del contenedor | A qué hora se cierra el día en los totales de uso. |
| `STREAM_FIRST_CHUNK_TIMEOUT_MS` | `200000` | Cuánto espera al primer token. Súbelo si usas modelos de razonamiento lentos. |
| `STREAM_STALL_TIMEOUT_MS` | `360000` | Cuánto espera entre token y token. |
| `HTTPS_PROXY`, `NO_PROXY` | ninguno | Proxy de salida hacia los proveedores. Si quieres uno por cuenta, está en **Proxy Pools**. |
| `HEADROOM_URL` | `http://localhost:8787` | Dónde está Headroom, el ahorrador de tokens. |
| `DATA_DIR` | `/app/data` en Docker; si no, `~/.9router` | Dónde se guarda la base de datos. |

> **Ojo con la seguridad:** cambia los cuatro secretos antes de exponer TRouter y activa **Require API key**. Si no, cualquiera que llegue a la URL puede tirar de tus cuentas. En la base de datos están tus tokens OAuth y tus API keys, así que protege el volumen y sus backups.

### Sin Docker

Necesitas Node.js 22 (la versión exacta está en `.nvmrc`).

```bash
cp .env.example .env
npm install
npm run build && PORT=20128 HOSTNAME=0.0.0.0 npm run start    # producción
npm run dev                                                 # desarrollo, en el puerto 20127
```

## Qué trae

| | |
|---|---|
| Proveedores | Más de 100: suscripciones (Claude Code, Codex, Gemini CLI, Antigravity, GitHub Copilot, Kiro, ...), proveedores con API key (NaN, OpenCode Go, DeepSeek, GLM, MiniMax, OpenRouter, ...), planes gratis y tus propios servidores compatibles con OpenAI. |
| Traducción de formatos | OpenAI Chat, OpenAI Responses, Claude Messages y Gemini, con tool calls, bloques de razonamiento e imágenes incluidos. |
| Combos | Listas de modelos con nombre, cada una con su estrategia, que se quedan en el modelo de reserva tras un fallback, con TTL de caché por miembro y ajuste del nivel de razonamiento. |
| Cuentas | Varias cuentas por proveedor con Fill first, Round robin o Reset first (según la cuota), afinidad de sesión y cooldowns. |
| Cuota en directo | La cuota de 5 h y la semanal salen de las cabeceras de Claude y Codex en cada petición, y también de las APIs de uso de cada proveedor. |
| Stats de uso | Tokens por tipo (entrada, lectura de caché, escritura de caché, salida), % de aciertos de caché, fallos, latencia p50/p95/p99 y TTFT, coste, y cualquier rango de tiempo con barras de hasta 1 segundo. |
| Ahorro de tokens | RTK (comprime la salida de las herramientas), Caveman (respuestas cortas), Ponytail (código mínimo) y, si quieres, el proxy Headroom. |
| Identidad de la petición | Cabeceras e identidad del cliente por proveedor y por cuenta. |
| Multimedia | Embeddings, rerank, voz a texto, texto a voz y crear o editar imágenes, si el proveedor lo soporta. |
| Seguridad | API keys con modelos restringidos por key, panel con contraseña, SSO opcional y pools de proxies de salida. |

## Combos

Un combo es un nombre de modelo detrás del que hay una lista ordenada de modelos. Por ejemplo:

| Combo | Miembros |
|---|---|
| `Senior` | `cc/claude-opus-5-5[1m]` → `cx/gpt-6.2-sol[1m]` → `nan/deepseek-v4-pro` |
| `Junior` | `ocg/deepseek-v4.1-flash` → `nan/deepseek-v4-flash` → `nan/glm5.3-flash` |

- **Cada combo con su estrategia.** Los nuevos vienen en `fallback`: contesta el primero y solo se pasa al siguiente si hay un error o se acaba la cuota (429, 402, no disponible).
- **Se queda donde ha caído.** Si una sesión salta al siguiente miembro, se queda ahí hasta que el primero vuelve a estar libre. Así no pierdes la caché de prompts.
- **Imágenes y PDF.** Si mandas imágenes o un PDF, la petición va a un miembro que sepa leerlos. Por eso `/v1/models` muestra lo que acepta el combo sumando lo de todos sus miembros.
- **Metadatos en `/v1/models`.** Cada combo da `context_length` y `max_completion_tokens` (el más bajo de sus miembros) y los `thinking_levels` del primero.
- **Nivel de razonamiento.** Si pides más razonamiento del que admite un miembro, se queda en su máximo.
- **Miembros `[1m]`.** La marca de contexto de 1M también vale dentro de un combo, y los miembros de Claude reciben la beta de contexto de 1M.
- **TTL de caché por miembro.** Desde el editor de combos eliges `5m` o `1h` para cada miembro de Claude.

## Cuentas

Lo configuras para todo en **Settings → Routing Strategy** o por proveedor desde su página:

| Estrategia | Qué hace |
|---|---|
| Fill first | Tira de las cuentas por orden de prioridad. |
| Round robin | Cambia de cuenta cada N llamadas. Una misma conversación se queda en su cuenta (afinidad de sesión). |
| Reset first | Gasta primero la cuenta cuya cuota se reinicia antes, para no dejar cuota sin usar. |

Reset first ordena las cuentas con una puntuación de «cuota que se perdería»: lo que te queda de la ventana de cuota más larga dividido entre las horas que faltan para que se reinicie. Las cuentas con la ventana de 5 h o la semanal agotada se saltan. Además, no cambia de cuenta a no ser que otra puntúe al menos un 25 % más, para no perder la caché de prompts. Los datos de cuota salen de las cabeceras de respuesta, de las APIs de uso y de una consulta en segundo plano para las cuentas que no se están usando.

## Stats de uso

- **Resumen:** totales, últimas peticiones con lectura y escritura de caché, y gráficas por proveedor y por modelo.
- **Gráficas:** tokens por tipo (entrada sin caché, lectura de caché, escritura de caché, salida), por modelo, peticiones (bien / con fallo), % de aciertos de caché, coste y percentiles de latencia.
- **Rangos de tiempo:** Hoy, 24 h, 48 h, 72 h, 7 d, 14 d, 30 d, Todo, o el rango que quieras desde el calendario.
- **Detalle:** de 1 segundo a 1 día por barra, filtros por proveedor, cuenta, modelo y estado, zoom arrastrando sobre la gráfica, tablas por modelo, proveedor, cuenta, endpoint o estado, y la lista de peticiones de ese rango.

## Cabeceras

Cada respuesta de chat trae:

| Cabecera | Qué lleva |
|---|---|
| `x-trouter-model` | El modelo que ha contestado, p. ej. `cc/claude-opus-5-5[1m]`. |
| `x-trouter-cache-ttl` | El TTL de la caché de prompts en segundos (`300` o `3600`), si el proveedor usa caché de prompts. |
| `x-trouter-account` | La cuenta que ha contestado. |
| `x-trouter-quota` | La cuota de esa cuenta en ese momento: `5h=0.43@1796581800;7d=0.79@1796760000` (parte gastada @ reinicio en segundos epoch). |
| `x-trouter-upstream-request-id` | El ID de la petición en el proveedor, por si tienes que abrirles un ticket. |

Si mandas `x-trouter-token-saver: off`, esa petición se salta todos los ahorradores de tokens.

## Desarrollo

```bash
npm install
cd tests && npm install
npx vitest run                              # todos los tests
npx vitest run unit/quota-reset-first.test.js
npx eslint .
```

- En `src/` está el panel en Next.js y las rutas de la API, en `open-sse/` el motor de enrutado y traducción, y en `tests/` los tests de Vitest.
- Antes de meterte en cambios gordos, léete [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) y [`open-sse/AGENTS.md`](../open-sse/AGENTS.md).
- Todo lo de combos y enrutado: [`docs/FORK-COMBOS.md`](../docs/FORK-COMBOS.md).
- Hay tests que fallan siempre porque necesitan credenciales reales o un worker en la nube. Compara con una ejecución anterior en vez de esperar que todo salga en verde.

## Apoyo

Si TRouter te ahorra tiempo o tokens:

- ☕ [Ko-fi — tasarren](https://ko-fi.com/tasarren)
- 💖 [GitHub Sponsors — tasarren](https://github.com/sponsors/tasarren)
- 𝕏 [@tasarren](https://x.com/tasarren)

¿Algún fallo o idea? Abre un [issue en GitHub](https://github.com/tasarren/TRouter/issues).

## Agradecimientos

- [9Router](https://github.com/decolua/9router), de decolua y colaboradores: el proyecto del que sale TRouter.
- [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI): la implementación original en Go en la que se inspiró 9Router.
- [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman), [Ponytail](https://github.com/DietrichGebert/ponytail) y [Headroom](https://github.com/chopratejas/headroom): de ahí salen las ideas de los ahorradores de tokens.

## Licencia

MIT: la tienes en [LICENSE](../LICENSE). El código original de 9Router es © decolua y colaboradores.
