<div align="center">
  <img src="../images/9router.png?1" alt="Panel de TRouter" width="800"/>

  # TRouter

  **Un único endpoint compatible con OpenAI para todas tus suscripciones de IA, claves de API y planes gratuitos.**
  Enrutado de cuentas según la cuota, combos de modelos por rol, control de la caché de prompts y analíticas de uso a fondo.

  [![Ko-fi](https://img.shields.io/badge/Ko--fi-tasarren-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/tasarren)
  [![X](https://img.shields.io/badge/X-@tasarren-000000?logo=x&logoColor=white)](https://x.com/tasarren)
  [![GitHub Sponsors](https://img.shields.io/badge/Sponsor-tasarren-EA4AAA?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/tasarren)
  [![Stars](https://img.shields.io/github/stars/tasarren/TRouter?style=flat&logo=github)](https://github.com/tasarren/TRouter/stargazers)
  [![Licencia: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../LICENSE)
  [![Node](https://img.shields.io/badge/node-22.23-339933?logo=node.js&logoColor=white)](../.nvmrc)

  [🇺🇸 English](../README.md) • 🇪🇸 Español

  [Empezar](#empezar) • [Configuración](#configuración) • [Funciones](#funciones) • [Combos](#combos-enrutado-por-rol) • [Cuentas](#estrategias-de-cuentas) • [Analíticas](#analíticas-de-uso) • [Cabeceras](#cabeceras-de-respuesta) • [Desarrollo](#desarrollo)
</div>

---

## Qué es

TRouter es una pasarela de IA autoalojada con panel web. Apunta Claude Code, Codex, OpenCode, Cursor, Cline o cualquier cliente compatible con OpenAI a una sola URL. TRouter elige el proveedor, la cuenta y el modelo, traduce el formato de la petición y te devuelve la respuesta en streaming.

```
Cliente (Claude Code, Codex, OpenCode, Cursor, ...)
        │  http://tu-servidor:20128/v1
        ▼
TRouter ── combo ── proveedor ── cuenta ──▶ Claude, Codex, NaN, OpenCode Go, Gemini, Antigravity, ...
        │  traducción de formatos (OpenAI ⇄ Claude ⇄ Gemini ⇄ Responses)
        │  ahorradores de tokens (RTK, Caveman, Ponytail, Headroom)
        └─ uso, cuota y latencia guardados en cada petición
```

TRouter nació como fork de [9Router](https://github.com/decolua/9router) y ahora es un proyecto propio. Algunos nombres internos (`9router-app`, `~/.9router`) se mantienen por compatibilidad.

## Empezar

Solo necesitas Docker con Compose. Tres comandos:

```bash
git clone https://github.com/tasarren/TRouter.git trouter && cd trouter
cp .env.example .env        # cambia los cuatro secretos del principio
docker compose up -d        # descarga ghcr.io/tasarren/trouter:latest
```

Si prefieres compilar desde el código, usa `docker compose up -d --build`. Para fijar una versión, pon `TROUTER_VERSION=0.1.0` en el `.env`.

Abre http://localhost:20128/dashboard y entra con `INITIAL_PASSWORD`. Los datos se guardan en el volumen `trouter-data`. Actualizar, copias de seguridad, HTTPS y Headroom: [DOCKER.md](../DOCKER.md).

### Primera configuración en el panel

1. **Providers**: conecta tus cuentas (login OAuth o clave de API).
2. **Endpoint & Key**: crea una clave de API y activa **Require API key**.
3. **Combo & Vision Adapter** (opcional): agrupa modelos en un combo, por ejemplo `Senior`.
4. **Settings → Routing Strategy** (opcional): elige cómo se reparten las cuentas.

### Conecta tu cliente

Vale cualquier cliente compatible con OpenAI. Configura:

| Ajuste | Valor |
|---|---|
| URL base | `http://localhost:20128/v1` |
| Clave de API | la clave de **Endpoint & Key** |
| Modelo | `proveedor/modelo`, como `cc/claude-sonnet-5-5` o `cx/gpt-6.1-terra`, o el nombre de un combo, como `Senior` |

Ejemplos:

```bash
# Claude Code
export ANTHROPIC_BASE_URL=http://localhost:20128/v1
export ANTHROPIC_AUTH_TOKEN=<tu clave de TRouter>

# Codex, OpenCode y otros clientes OpenAI
export OPENAI_BASE_URL=http://localhost:20128/v1
export OPENAI_API_KEY=<tu clave de TRouter>

# Comprobar
curl http://localhost:20128/v1/models -H "Authorization: Bearer <tu clave de TRouter>"
```

**CLI Tools**, en el panel, te escribe la configuración de Claude Code, Codex, OpenCode, Cline, Kilo, Droid y otros con un clic.

## Configuración

Los ajustes vienen de dos sitios:

- **`.env`**: secretos y ajustes del servidor, se leen al arrancar. Reinicia tras cambiarlos (`docker compose up -d`).
- **Panel**: proveedores, cuentas, combos, claves y enrutado, guardados en la base de datos. Se aplican al momento.

| Variable | Por defecto | Para qué sirve |
|---|---|---|
| `INITIAL_PASSWORD` | `123456` | Contraseña del panel hasta que la cambies en Settings. |
| `JWT_SECRET` | se genera en el volumen | Firma la cookie de sesión del panel. |
| `API_KEY_SECRET` | valor interno | Firma las claves de API de los clientes. Si lo cambias, las claves existentes dejan de valer. |
| `MACHINE_ID_SALT` | valor interno | Forma parte del formato de las claves. Si lo cambias, las claves existentes dejan de valer. |
| `BASE_URL`, `NEXT_PUBLIC_BASE_URL` | `http://localhost:20128` | URL pública que muestra el panel y que usan las configuraciones generadas. |
| `AUTH_COOKIE_SECURE` | `false` | Ponlo a `true` detrás de HTTPS. |
| `ENABLE_REQUEST_LOGS` | `false` | Volcados completos de peticiones en disco. Ocupan mucho: solo para depurar en local. |
| `OBSERVABILITY_ENABLED` | `true` | Guarda los detalles recientes para **Usage → Details**. |
| `TZ` | zona del contenedor | Corte de día para los totales de uso. |
| `STREAM_FIRST_CHUNK_TIMEOUT_MS` | `200000` | Espera al primer token. Súbelo para modelos de razonamiento lentos. |
| `STREAM_STALL_TIMEOUT_MS` | `360000` | Espera entre tokens. |
| `HTTPS_PROXY`, `NO_PROXY` | ninguno | Proxy de salida hacia los proveedores. Los proxies por cuenta están en **Proxy Pools**. |
| `HEADROOM_URL` | `http://localhost:8787` | Ahorrador de tokens Headroom. |
| `DATA_DIR` | `/app/data` en Docker, si no `~/.9router` | Dónde vive la base de datos. |

> **Seguridad:** cambia los cuatro secretos antes de exponer TRouter y activa **Require API key**. Si no, cualquiera que llegue a la URL puede usar tus cuentas. La base de datos guarda tus tokens OAuth y claves de API: protege el volumen y sus copias.

### Sin Docker

Necesitas Node.js 22 (mira `.nvmrc`).

```bash
cp .env.example .env
npm install
npm run build && PORT=20128 HOSTNAME=0.0.0.0 npm run start    # producción
npm run dev                                                 # desarrollo en el puerto 20127
```

## Funciones

| Área | Qué tienes |
|---|---|
| Proveedores | Más de 100 proveedores: suscripciones (Claude Code, Codex, Gemini CLI, Antigravity, GitHub Copilot, Kiro, ...), proveedores con clave de API (NaN, OpenCode Go, DeepSeek, GLM, MiniMax, OpenRouter, ...), planes gratuitos y servidores propios compatibles con OpenAI. |
| Traducción de formatos | OpenAI Chat, OpenAI Responses, Claude Messages y Gemini, con llamadas a herramientas, bloques de razonamiento e imágenes. |
| Combos | Listas de modelos con nombre, con estrategia propia, permanencia tras un fallback, TTL de caché por miembro y ajuste del nivel de razonamiento. |
| Cuentas | Varias cuentas por proveedor con Fill first, Round robin o Reset first (según la cuota), afinidad de sesión y tiempos de espera. |
| Cuota en directo | Cuota de 5 h y semanal leída de las cabeceras de respuesta de Claude y Codex en cada petición, además de las APIs de uso de cada proveedor. |
| Analíticas de uso | Tipos de token (entrada, lectura de caché, escritura de caché, salida), tasa de acierto de caché, fallos, latencia p50/p95/p99 y TTFT, coste, cualquier rango de tiempo con intervalos de hasta 1 segundo. |
| Ahorradores de tokens | RTK (comprime la salida de herramientas), Caveman (respuestas escuetas), Ponytail (código mínimo) y proxy Headroom opcional. |
| Identidad de petición | Cabeceras e identidad de cliente por proveedor y por cuenta. |
| Multimedia | Embeddings, rerank, voz a texto, texto a voz y generación/edición de imágenes si el proveedor lo permite. |
| Seguridad | Claves de API con modelos restringidos por clave, acceso al panel con contraseña, SSO opcional y pools de proxies de salida. |

## Combos (enrutado por rol)

Un combo es un nombre de modelo que apunta a una lista ordenada de miembros, por ejemplo:

| Combo | Miembros |
|---|---|
| `Senior` | `cc/claude-opus-5-5[1m]` → `cx/gpt-6.2-sol[1m]` → `nan/deepseek-v4-pro` |
| `Junior` | `ocg/deepseek-v4.1-flash` → `nan/deepseek-v4-flash` → `nan/glm5.3-flash` |

- **Estrategia por combo.** Los combos nuevos usan `fallback`: responde el primer miembro y el siguiente solo entra si hay error o falta cuota (429, 402, no disponible).
- **Permanencia tras un fallback.** Si una sesión pasa al siguiente miembro, se queda ahí hasta que termina la espera del principal. Así la caché de prompts sigue caliente.
- **Sabe de multimedia.** Una petición con imágenes o PDF va a un miembro que pueda leerlos. `/v1/models` muestra las modalidades de un combo como la unión de las de sus miembros.
- **Metadatos en `/v1/models`.** Cada combo indica `context_length` y `max_completion_tokens` (el mínimo de sus miembros) y los `thinking_levels` de su primer miembro.
- **Ajuste del razonamiento.** Si pides un nivel de razonamiento más alto que el máximo de un miembro, se usa ese máximo.
- **Miembros `[1m]`.** La marca de contexto de 1M también funciona en los miembros. Los miembros de Claude reciben la beta de contexto de 1M.
- **TTL de caché por miembro.** En el editor de combos eliges un TTL de caché de `5m` o `1h` para cada miembro de Claude.

## Estrategias de cuentas

Se configura para todo en **Settings → Routing Strategy**, o por proveedor en la página de cada proveedor:

| Estrategia | Comportamiento |
|---|---|
| Fill first | Usa las cuentas por orden de prioridad. |
| Round robin | Rota de cuenta cada N llamadas. Una conversación mantiene su cuenta (afinidad de sesión). |
| Reset first | Usa primero la cuenta cuya cuota sin gastar se reinicia antes, para que no se pierda cuota. |

Reset first ordena las cuentas por una puntuación de desperdicio: la parte que queda de la ventana de cuota más larga dividida entre las horas que faltan para que se reinicie. Las cuentas con la ventana de 5 h o la semanal agotada se saltan. La cuenta actual se mantiene salvo que otra puntúe al menos un 25 % más, así la caché de prompts sigue caliente. Los datos de cuota salen de las cabeceras de respuesta, de las APIs de uso y de una lectura en segundo plano para las cuentas inactivas.

## Analíticas de uso

- **Resumen:** totales, peticiones recientes con lectura y escritura de caché, y gráficos por proveedor y por modelo.
- **Gráficos:** tokens por tipo (entrada sin caché, lectura de caché, escritura de caché, salida), por modelo, peticiones (correctas / fallidas), % de acierto de caché, coste y percentiles de latencia.
- **Rangos de tiempo:** Hoy, 24 h, 48 h, 72 h, 7 d, 14 d, 30 d, Todo, o un rango a medida desde el calendario.
- **Detalle:** granularidad de 1 segundo a 1 día, filtros por proveedor, cuenta, modelo y estado, zoom arrastrando, tablas por modelo, proveedor, cuenta, endpoint o estado, y la lista de peticiones del rango elegido.

## Cabeceras de respuesta

Cada respuesta de chat incluye:

| Cabecera | Valor |
|---|---|
| `x-trouter-model` | El miembro o modelo que ha respondido, p. ej. `cc/claude-opus-5-5[1m]`. |
| `x-trouter-cache-ttl` | TTL de la caché de prompts en segundos (`300` o `3600`) cuando el proveedor usa caché de prompts. |
| `x-trouter-account` | El nombre de la cuenta que ha respondido. |
| `x-trouter-quota` | Cuota en directo de esa cuenta: `5h=0.43@1796581800;7d=0.79@1796760000` (fracción usada @ reinicio en segundos epoch). |
| `x-trouter-upstream-request-id` | El id de petición del proveedor, para abrir tickets de soporte. |

Envía `x-trouter-token-saver: off` para saltarte todos los ahorradores de tokens en una petición.

## Desarrollo

```bash
npm install
cd tests && npm install
npx vitest run                              # toda la batería
npx vitest run unit/quota-reset-first.test.js
npx eslint .
```

- `src/` tiene el panel Next.js y las rutas de API, `open-sse/` el motor de enrutado y traducción, y `tests/` la batería de Vitest.
- Léete [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) y [`open-sse/AGENTS.md`](../open-sse/AGENTS.md) antes de hacer cambios grandes.
- Detalles de combos y enrutado: [`docs/FORK-COMBOS.md`](../docs/FORK-COMBOS.md).
- La batería tiene fallos conocidos que necesitan credenciales reales o un worker en la nube. Compara con una ejecución de referencia en vez de esperar todo en verde.

## Apoyo

Si TRouter te ahorra tiempo o tokens:

- ☕ [Ko-fi — tasarren](https://ko-fi.com/tasarren)
- 💖 [GitHub Sponsors — tasarren](https://github.com/sponsors/tasarren)
- 𝕏 [@tasarren](https://x.com/tasarren)

Fallos e ideas: [issues de GitHub](https://github.com/tasarren/TRouter/issues).

## Agradecimientos

- [9Router](https://github.com/decolua/9router), de decolua y colaboradores: el proyecto del que nació TRouter.
- [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI): la implementación original en Go que inspiró 9Router.
- [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman), [Ponytail](https://github.com/DietrichGebert/ponytail) y [Headroom](https://github.com/chopratejas/headroom): las ideas detrás de los ahorradores de tokens.

## Licencia

MIT: mira [LICENSE](../LICENSE). Código original de 9Router © decolua y colaboradores.
