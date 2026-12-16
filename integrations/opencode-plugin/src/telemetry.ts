/**
 * Direct-call telemetry for the TRouter OpenCode plugin.
 *
 * Observes only: reads durable step events, allowlisted headers and error signals.
 * It never reads or changes provider auth headers, credentials, success bodies,
 * prompts or raw provider data. Network delivery is detached, bounded and fail-open.
 */
import type { Plugin } from "@opencode/plugin"

type OpenCodePluginContext = Plugin.Context

export interface TelemetryOptions {
  /** TRouter base URL including /v1, e.g. http://127.0.0.1:20128/v1 */
  baseURL: string
  /** Dedicated TRouter API key used only for ingest. */
  key: string
  /** TRouter provider base URLs whose calls must not be reported again. */
  routerURLs: string[]
  /** OpenCode provider IDs that point at TRouter; their steps are never direct. */
  routerProviders?: readonly string[] | Set<string>
  /** Account ID per provider when no transport signal has one, e.g. google-ai-plan email hash. */
  providerAccounts?: Map<string, string>
}

export interface TelemetryQuotaWindow {
  window: string
  /** Used fraction 0..1. */
  used: number
  /** Epoch milliseconds. */
  resetAt: number
}

export interface TelemetryLimit {
  kind: "allowance" | "burst"
  resetAt?: number
}

export interface TelemetryUsageEvent {
  id: string
  /** Epoch milliseconds of the step dispatch. */
  at: number
  provider: string
  model: string
  accountId?: string
  input: number
  output: number
  cached: number
  cacheWrite: number
  reasoning: number
  status: "ok" | "error"
  durationMs?: number
  quota?: TelemetryQuotaWindow[]
  limit?: TelemetryLimit
}

export interface TelemetryModelRef {
  readonly id: string
  readonly providerID: string
}

export interface TelemetryHeaders {
  get(name: string): string | null
}

export interface TelemetryHttpRequest {
  readonly url: string
  readonly headers: TelemetryHeaders
}

export interface TelemetryHttpResponse {
  readonly status: number
  readonly headers: TelemetryHeaders
  clone(): { text(): Promise<string> }
}

export interface TelemetryHttpEvent {
  readonly sessionID: string
  readonly agent?: string
  readonly kind?: string
  readonly model: TelemetryModelRef
  readonly request: TelemetryHttpRequest
  readonly response?: TelemetryHttpResponse
}

export interface TelemetryWsHandshakeEvent {
  readonly sessionID: string
  readonly agent?: string
  readonly kind?: string
  readonly model: TelemetryModelRef
  readonly url: string
  readonly headers: Readonly<Record<string, string | undefined>>
}

/** Outbound WS frame context. The frame itself is intentionally not exposed or read. */
export interface TelemetryWsSendEvent {
  readonly sessionID: string
  readonly agent?: string
  readonly kind?: string
  readonly model: TelemetryModelRef
}

export interface TelemetryWsReceiveEvent {
  readonly sessionID: string
  readonly agent?: string
  readonly kind?: string
  readonly model: TelemetryModelRef
  readonly frame: string
}

export type TelemetryHookMap = {
  "http.request": TelemetryHttpEvent
  "http.response": TelemetryHttpEvent
  "experimental.ws.handshake": TelemetryWsHandshakeEvent
  "experimental.ws.send": TelemetryWsSendEvent
  "experimental.ws.receive": TelemetryWsReceiveEvent
}

export type TelemetryEventType = "session.step.started" | "session.step.ended" | "session.step.failed"

export interface TelemetryEvent {
  readonly type: string
  readonly id?: string
  readonly created?: number
  readonly data?: unknown
}

/**
 * Structural subset of OpenCode v2's plugin Context that telemetry needs.
 * Wire it as `registerTelemetry(context, options)` from the plugin setup hook.
 * Only `context.session.hook` and `context.event.subscribe` are touched.
 */
export interface TelemetryContext {
  readonly session: {
    hook<Name extends keyof TelemetryHookMap>(
      name: Name,
      callback: (event: TelemetryHookMap[Name]) => void | Promise<void>,
    ): Promise<unknown>
  }
  readonly event: {
    subscribe(options?: {
      readonly types?: ReadonlyArray<TelemetryEventType>
      readonly signal?: AbortSignal
    }): AsyncIterable<TelemetryEvent>
  }
}

// Compile-time check that OpenCode's real Context can be passed directly.
type _OpenCodeContextCompatible = OpenCodePluginContext extends TelemetryContext ? true : never
const _openCodeContextCompatible: _OpenCodeContextCompatible = true
void _openCodeContextCompatible

type Observation = {
  at: number
  skip?: boolean
  codex?: boolean
  accountId?: string
  quota?: TelemetryQuotaWindow[]
  limit?: TelemetryLimit
  limitPromise?: Promise<TelemetryLimit | undefined>
  wsCallKey?: string
  wsToken?: number
}

type PendingStep = {
  sessionID: string
  provider: string
  model: string
  startedAt: number
}

type WsCall = {
  token: number
  at: number
  phase: "handshake" | "active"
  skip: boolean
  codex: boolean
  accountId?: string
}

type SkipBase = { scheme: string; host: string; path: string }

type StreamReaderLike = {
  read(): Promise<{ done: boolean; value?: Uint8Array | ArrayBuffer | null }>
  cancel?: () => Promise<unknown>
  releaseLock?: () => void
}

const STEP_EVENT_TYPES: readonly TelemetryEventType[] = [
  "session.step.started",
  "session.step.ended",
  "session.step.failed",
]

const MAX_QUEUE = 500
const MAX_BATCH = 100
const FLUSH_DELAY_MS = 1000
const INGEST_TIMEOUT_MS = 5000
const MAX_SEEN = 2000
const MAX_PENDING = 2000
const MAX_OBSERVATION_KEYS = 500
const MAX_OBSERVATIONS_PER_KEY = 64
const MAX_WS_CALLS = 200
const OBSERVATION_TTL_MS = 10 * 60 * 1000
const MAX_GOOGLE_ERROR_BYTES = 64 * 1024
const GOOGLE_ERROR_TIMEOUT_MS = 250
const MIN_EPOCH_MS = Date.UTC(2000, 0, 1)
const MAX_EPOCH_MS = Date.UTC(2100, 0, 1)
const MAX_COUNT = 1_000_000_000
const GOOGLE_PROVIDER = "google-ai-plan"
const GOOGLE_ERROR_STATUSES = new Set([400, 402, 403, 429])
const CODEX_PATH = "/backend-api/codex"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value)

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0

const clampFraction = (value: number, fallback = 0) =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback

const normalizeCount = (value: unknown) => {
  if (!isFiniteNumber(value)) return 0
  return Math.min(MAX_COUNT, Math.max(0, Math.round(value)))
}

const normalizeEpochMs = (value: unknown): number | undefined => {
  if (!isFiniteNumber(value)) return undefined
  const rounded = Math.round(value)
  return rounded >= MIN_EPOCH_MS && rounded <= MAX_EPOCH_MS ? rounded : undefined
}

const stringField = (record: Record<string, unknown>, key: string) => {
  const value = record[key]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

const modelOf = (value: unknown): TelemetryModelRef | undefined => {
  if (!isRecord(value)) return undefined
  if (!isNonEmptyString(value.providerID) || !isNonEmptyString(value.id)) return undefined
  return { providerID: value.providerID, id: value.id }
}

const headerValue = (headers: unknown, name: string): string | null => {
  if (!headers) return null
  if (typeof (headers as TelemetryHeaders).get === "function") {
    try {
      return (headers as TelemetryHeaders).get(name)
    } catch {
      return null
    }
  }
  if (!isRecord(headers)) return null
  const lower = name.toLowerCase()
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== lower) continue
    const value = headers[key]
    return typeof value === "string" ? value : null
  }
  return null
}

const headerNumber = (value: string | null): number | null => {
  if (value === null) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const number = Number(trimmed)
  return Number.isFinite(number) ? number : null
}

const headerNumberFrom = (headers: unknown, name: string) => headerNumber(headerValue(headers, name))

const trimmedHeader = (headers: unknown, name: string) => {
  const value = headerValue(headers, name)
  if (value === null) return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

const hasHeader = (headers: unknown, name: string) => headerValue(headers, name) !== null

const parseSkipBases = (baseURL: string, routerURLs: readonly string[]): SkipBase[] => {
  const bases: SkipBase[] = []
  for (const raw of [baseURL, ...routerURLs]) {
    if (typeof raw !== "string" || !raw.trim()) continue
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      continue
    }
    const scheme = url.protocol === "ws:" ? "http:" : url.protocol === "wss:" ? "https:" : url.protocol
    if (scheme !== "http:" && scheme !== "https:") continue
    const path = url.pathname.replace(/\/+$/, "") || "/"
    bases.push({ scheme, host: url.host, path })
  }
  return bases
}

const isRouterURL = (url: string | undefined, bases: readonly SkipBase[]) => {
  if (!url || !bases.length) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  const scheme = parsed.protocol === "ws:" ? "http:" : parsed.protocol === "wss:" ? "https:" : parsed.protocol
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/"
  const host = parsed.host
  return bases.some((base) => {
    if (base.scheme !== scheme || base.host !== host) return false
    if (base.path === "/") return true
    return pathname === base.path || pathname.startsWith(`${base.path}/`)
  })
}

const isCodexChatGPTURL = (value: string | undefined) => {
  if (!value) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  const scheme = url.protocol === "https:" ? "https:" : url.protocol === "wss:" ? "https:" : url.protocol
  if (scheme !== "https:" || url.hostname.toLowerCase() !== "chatgpt.com" || url.port !== "") return false
  const path = url.pathname.replace(/\/+$/, "") || "/"
  return path === CODEX_PATH || path.startsWith(`${CODEX_PATH}/`)
}

const epochSecondsToMs = (value: number) => (value < 1e11 ? value * 1000 : value)

const codexWindowKey = (minutes: number): string | null => {
  if (!isFiniteNumber(minutes) || minutes <= 0 || !Number.isInteger(minutes)) return null
  if (minutes === 300) return "5h"
  if (minutes === 10080) return "7d"
  return `${minutes}m`
}

const addWindow = (
  windows: TelemetryQuotaWindow[],
  window: string | null,
  used: number | null,
  reset: number | null,
) => {
  if (!window || used === null || reset === null || reset <= 0) return
  const resetAt = normalizeEpochMs(epochSecondsToMs(reset))
  if (resetAt === undefined) return
  const next = { window, used: clampFraction(used), resetAt }
  const index = windows.findIndex((item) => item.window === window)
  if (index === -1) windows.push(next)
  else windows[index] = next
}

const parseClaudeQuota = (headers: unknown): TelemetryQuotaWindow[] => {
  const windows: TelemetryQuotaWindow[] = []
  for (const key of ["5h", "7d", "7d_oi"]) {
    const usedHeader = headerNumberFrom(headers, `anthropic-ratelimit-unified-${key}-utilization`)
    const reset = headerNumberFrom(headers, `anthropic-ratelimit-unified-${key}-reset`)
    const rejected = (trimmedHeader(headers, `anthropic-ratelimit-unified-${key}-status`) ?? "").toLowerCase() === "rejected"
    const used = usedHeader ?? (rejected ? 1 : null)
    addWindow(windows, key, used, reset)
  }
  return windows
}

const parseCodexHeaders = (headers: unknown): TelemetryQuotaWindow[] => {
  const windows: TelemetryQuotaWindow[] = []
  for (const slot of ["primary", "secondary"]) {
    const minutes = headerNumberFrom(headers, `x-codex-${slot}-window-minutes`)
    const usedPercent = headerNumberFrom(headers, `x-codex-${slot}-used-percent`)
    const reset = headerNumberFrom(headers, `x-codex-${slot}-reset-at`)
    if (minutes === null || usedPercent === null || reset === null || reset <= 0) continue
    const key = codexWindowKey(minutes)
    if (!key) continue
    addWindow(windows, key, usedPercent / 100, reset)
  }
  return windows
}

const pickNumber = (...values: unknown[]): number | null => {
  for (const value of values) if (isFiniteNumber(value)) return value
  return null
}

const parseCodexLimitWindow = (value: unknown) => {
  if (!isRecord(value)) return undefined
  const usedPercent = pickNumber(value.used_percent, value.usedPercent, value.percent_used)
  if (usedPercent === null) return undefined
  let minutes = pickNumber(value.window_minutes, value.windowMinutes)
  if (minutes === null) {
    const seconds = pickNumber(
      value.limit_window_seconds,
      value.limitWindowSeconds,
      value.window_seconds,
      value.windowSeconds,
    )
    if (seconds !== null) minutes = seconds / 60
  }
  const reset = pickNumber(value.reset_at, value.resets_at, value.resetAt, value.resetsAt)
  if (minutes === null || reset === null || reset <= 0) return undefined
  const window = codexWindowKey(minutes)
  if (!window) return undefined
  return { window, used: usedPercent / 100, reset }
}

const parseCodexLimitObject = (value: unknown): TelemetryQuotaWindow[] => {
  if (!isRecord(value)) return []
  const windows: TelemetryQuotaWindow[] = []
  for (const slot of ["primary", "secondary"]) {
    const parsed = parseCodexLimitWindow(value[slot] ?? value[`${slot}_window`])
    if (parsed) addWindow(windows, parsed.window, parsed.used, parsed.reset)
  }
  return windows
}

const parseCodexRateLimitFrame = (frame: string): TelemetryQuotaWindow[] => {
  if (!frame.includes("codex.rate_limits")) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(frame)
  } catch {
    return []
  }
  if (!isRecord(parsed) || parsed.type !== "codex.rate_limits") return []
  const data = isRecord(parsed.data) ? parsed.data : undefined
  const candidates = [
    parsed.rate_limits,
    parsed.rate_limit,
    data?.rate_limits,
    data?.rate_limit,
    data,
    parsed,
  ]
  for (const candidate of candidates) {
    const windows = parseCodexLimitObject(candidate)
    if (windows.length) return windows
  }
  return []
}

const parseRetryDelay = (value: string): number | undefined => {
  const match = /^(\d+(?:\.\d+)?)s$/i.exec(value.trim())
  if (!match) return undefined
  const seconds = Number(match[1])
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined
}

const parseDurationSeconds = (value: string): number | undefined => {
  const text = value.trim()
  if (!text) return undefined
  const retry = /retry\s+in\s+((?:\d+(?:\.\d+)?\s*[dhms]\s*)+)/i.exec(text)
  const reset = /resets?\s+in\s+((?:\d+(?:\.\d+)?\s*[dhms]\s*)+)/i.exec(text)
  const raw = retry?.[1] ?? reset?.[1]
  if (!raw) return undefined
  const unit: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1 }
  let seconds = 0
  let matched = false
  for (const part of raw.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) {
    matched = true
    seconds += Number(part[1]) * unit[part[2]!.toLowerCase()!]
  }
  return matched && Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined
}

const parseRetryAfterHeader = (value: string | null, now: number): number | undefined => {
  if (value === null) return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds : undefined
  const date = Date.parse(trimmed)
  if (Number.isNaN(date)) return undefined
  const delta = (date - now) / 1000
  return delta >= 0 ? delta : 0
}

const parseGoogleLimit = (
  status: number,
  text: string,
  headers: unknown,
  now: number,
): TelemetryLimit | undefined => {
  if (!GOOGLE_ERROR_STATUSES.has(status) || !text) return undefined
  let message = ""
  let retryDelay = ""
  const violations: Array<{ quotaId?: string; quotaValue?: string | number }> = []
  try {
    const body = JSON.parse(text)
    const error = isRecord(body) ? body.error : undefined
    if (typeof error === "string") message = error
    else if (isRecord(error)) {
      if (typeof error.message === "string") message = error.message
      if (Array.isArray(error.details)) {
        for (const detail of error.details) {
          if (!isRecord(detail)) continue
          const type = typeof detail["@type"] === "string" ? detail["@type"] : ""
          if (type.endsWith("google.rpc.RetryInfo") && typeof detail.retryDelay === "string" && !retryDelay) {
            retryDelay = detail.retryDelay
          }
          if (type.endsWith("google.rpc.QuotaFailure") && Array.isArray(detail.violations)) {
            for (const violation of detail.violations) {
              if (!isRecord(violation)) continue
              violations.push({
                ...(typeof violation.quotaId === "string" ? { quotaId: violation.quotaId } : {}),
                ...(typeof violation.quotaValue === "string" || typeof violation.quotaValue === "number"
                  ? { quotaValue: violation.quotaValue }
                  : {}),
              })
            }
          }
        }
      }
    }
  } catch {
    // Non-JSON error bodies are not parsed.
  }
  if (!message && !violations.length && !retryDelay) return undefined

  const wait =
    parseDurationSeconds(message) ??
    parseRetryDelay(retryDelay) ??
    parseRetryAfterHeader(headerValue(headers, "retry-after"), now) ??
    0

  const allowanceMessage =
    /reached (?:your )?(?:monthly|today's) .*?(?:allowance|limit)/i.test(message) ||
    /monthly .*?allowance/i.test(message)
  const allowanceId = violations.some(
    (violation) => typeof violation.quotaId === "string" && /(?:Month|Per30Days|Week|PerDay)/i.test(violation.quotaId),
  )
  const zeroQuota = violations.some((violation) => String(violation.quotaValue) === "0")
  const upgradeOnly = /please upgrade your tier/i.test(message) && !/please retry in/i.test(message) && wait <= 0
  const sanitized =
    /rate limit exceeded(?: for model \S+)? \((?:limit: (\d+) )?(?:tokens|requests|usage|allowance) per (?:month|day)\)/i.exec(
      message,
    )
  if (sanitized?.[1] === "0") return undefined
  if (!allowanceMessage && (zeroQuota || upgradeOnly)) return undefined

  let kind: TelemetryLimit["kind"] | undefined
  if (allowanceMessage || allowanceId || sanitized || wait >= 300) kind = "allowance"
  else {
    const burstId = violations.some(
      (violation) =>
        typeof violation.quotaId === "string" && /(?:PerMinute|PerSecond|Minute|Second)/i.test(violation.quotaId),
    )
    const burstMessage = /rate limit exceeded|too many requests|limiting requests|per minute|per second/i.test(message)
    if ((burstId || burstMessage) && status === 429) kind = "burst"
  }
  if (!kind) return undefined
  if (wait > 0) {
    const resetAt = normalizeEpochMs(now + wait * 1000)
    if (resetAt !== undefined) return { kind, resetAt }
  }
  return { kind }
}

const readBoundedResponseText = async (
  response: TelemetryHttpResponse,
  maxBytes: number,
  timeoutMs: number,
): Promise<string | undefined> => {
  let timer: (ReturnType<typeof setTimeout> & { unref?: () => void }) | undefined
  let reader: StreamReaderLike | undefined
  try {
    const cloned = response.clone() as unknown as { text(): Promise<string>; body?: unknown }
    const body = cloned.body
    const getReader =
      body && typeof (body as { getReader?: unknown }).getReader === "function"
        ? (body as { getReader(): StreamReaderLike }).getReader()
        : undefined
    if (getReader) {
      reader = getReader
      const timeout = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs)
        timer.unref?.()
      })
      const readAll = (async (): Promise<string | undefined> => {
        const decoder = new TextDecoder()
        let text = ""
        let total = 0
        try {
          while (true) {
            const chunk = await reader!.read()
            if (chunk.done) break
            const value = chunk.value
            const bytes =
              value instanceof Uint8Array
                ? value
                : value instanceof ArrayBuffer
                  ? new Uint8Array(value)
                  : undefined
            if (!bytes) return undefined
            total += bytes.byteLength
            if (total > maxBytes) return undefined
            text += decoder.decode(bytes, { stream: true })
          }
          text += decoder.decode()
          return text
        } catch {
          return undefined
        }
      })()
      const result = await Promise.race([readAll, timeout])
      if (result === undefined) {
        try {
          void Promise.resolve(reader.cancel?.()).catch(() => {})
        } catch {
          // fail open
        }
      }
      return result
    }
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs)
      timer.unref?.()
    })
    const text = await Promise.race([
      Promise.resolve()
        .then(() => cloned.text())
        .catch(() => undefined),
      timeout,
    ])
    if (typeof text !== "string" || text.length > maxBytes) return undefined
    return text
  } catch {
    return undefined
  } finally {
    if (timer) clearTimeout(timer)
    try {
      reader?.releaseLock?.()
    } catch {
      // fail open
    }
  }
}

const readGoogleLimit = async (
  response: TelemetryHttpResponse,
  status: number,
  headers: unknown,
  now: number,
): Promise<TelemetryLimit | undefined> => {
  try {
    const text = await readBoundedResponseText(response, MAX_GOOGLE_ERROR_BYTES, GOOGLE_ERROR_TIMEOUT_MS)
    if (text === undefined) return undefined
    return parseGoogleLimit(status, text, headers, now)
  } catch {
    return undefined
  }
}

const observationKey = (sessionID: unknown, model: TelemetryModelRef | undefined) => {
  if (!isNonEmptyString(sessionID) || !model) return undefined
  return `${sessionID}\u0000${model.providerID}\u0000${model.id}`
}

const wsCallKey = (event: { sessionID?: unknown; agent?: unknown; kind?: unknown }, model: TelemetryModelRef) => {
  const agent = typeof event.agent === "string" ? event.agent : ""
  const kind = typeof event.kind === "string" ? event.kind : ""
  return `${String(event.sessionID)}\u0000${model.providerID}\u0000${model.id}\u0000${agent}\u0000${kind}`
}

const tokenNumbers = (tokens: unknown) => {
  const record = isRecord(tokens) ? tokens : {}
  const cache = isRecord(record.cache) ? record.cache : {}
  const nonNegative = (value: unknown) => (isFiniteNumber(value) && value >= 0 ? value : 0)
  const input = nonNegative(record.input)
  const cached = nonNegative(cache.read)
  const cacheWrite = nonNegative(cache.write)
  return {
    // OpenCode reports non-cached input separately; ingest expects total prompt tokens.
    input: normalizeCount(input + cached + cacheWrite),
    output: normalizeCount(record.output),
    cached: normalizeCount(cached),
    cacheWrite: normalizeCount(cacheWrite),
    reasoning: normalizeCount(record.reasoning),
  }
}

const quotaSortOrder = ["5h", "7d", "7d_oi", "30d"]
const sortQuota = (windows: TelemetryQuotaWindow[]) =>
  windows.sort((a, b) => {
    const ai = quotaSortOrder.indexOf(a.window)
    const bi = quotaSortOrder.indexOf(b.window)
    if (ai !== -1 || bi !== -1) return (ai === -1 ? quotaSortOrder.length : ai) - (bi === -1 ? quotaSortOrder.length : bi)
    return a.window.localeCompare(b.window)
  })

/**
 * Register telemetry hooks and event observer. Returns a cleanup function.
 * Hook callbacks never wait for TRouter ingest or unbounded Google error bodies.
 * Ingest failures drop/fail silently.
 */
export async function registerTelemetry(
  context: TelemetryContext,
  options: TelemetryOptions,
): Promise<() => void> {
  const { baseURL, key } = options
  const skipBases = parseSkipBases(baseURL, Array.isArray(options.routerURLs) ? options.routerURLs : [])
  // Live set: the caller may add providers found later (provider transforms rerun on reload).
  const routerProviders = options.routerProviders instanceof Set ? options.routerProviders : new Set(options.routerProviders ?? [])
  const ingestURL = `${String(baseURL ?? "").replace(/\/+$/, "")}/trouter/usage/ingest`

  const pendingSteps = new Map<string, PendingStep>()
  const observations = new Map<string, Observation[]>()
  const wsCalls = new Map<string, WsCall>()
  let wsSequence = 0
  const seen = new Set<string>()
  const queue: TelemetryUsageEvent[] = []
  const registrations: Array<{ dispose?: () => unknown }> = []
  const abort = new AbortController()
  let stopped = false
  let flushing = false
  let timer: (ReturnType<typeof setTimeout> & { unref?: () => void }) | undefined

  const addSeen = (id: string) => {
    if (seen.size >= MAX_SEEN) {
      const oldest = seen.values().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }
    seen.add(id)
  }

  const addObservation = (key: string, observation: Observation) => {
    let list = observations.get(key)
    if (!list) {
      if (observations.size >= MAX_OBSERVATION_KEYS) {
        const oldestKey = observations.keys().next().value
        if (oldestKey !== undefined) observations.delete(oldestKey)
      }
      list = []
      observations.set(key, list)
    }
    list.push(observation)
    if (list.length > MAX_OBSERVATIONS_PER_KEY) list.splice(0, list.length - MAX_OBSERVATIONS_PER_KEY)
  }

  const setWsCall = (key: string, call: WsCall) => {
    if (wsCalls.size >= MAX_WS_CALLS && !wsCalls.has(key)) {
      const oldest = wsCalls.keys().next().value
      if (oldest !== undefined) wsCalls.delete(oldest)
    }
    wsCalls.set(key, call)
  }

  const takeObservations = (key: string, since: number, until: number | undefined) => {
    const list = observations.get(key)
    if (!list?.length) return undefined
    const lower = since > 0 ? since : -Infinity
    const upper = until !== undefined ? until : Infinity
    const matched: Observation[] = []
    const remaining: Observation[] = []
    const now = Date.now()
    for (const observation of list) {
      if (observation.at >= lower && observation.at < upper) matched.push(observation)
      else if (observation.at >= upper && now - observation.at < OBSERVATION_TTL_MS) remaining.push(observation)
    }
    if (remaining.length) observations.set(key, remaining)
    else observations.delete(key)
    if (!matched.length) return undefined

    let skip = false
    let codex = false
    let accountId: string | undefined
    let limit: TelemetryLimit | undefined
    const limitPromises: Promise<TelemetryLimit | undefined>[] = []
    const windows = new Map<string, TelemetryQuotaWindow>()
    const wsCleanups: Array<{ key: string; token: number }> = []
    for (const observation of matched) {
      if (observation.skip) skip = true
      if (observation.codex) codex = true
      if (observation.accountId) accountId = observation.accountId
      if (observation.limit) limit = observation.limit
      if (observation.limitPromise) limitPromises.push(observation.limitPromise)
      if (observation.wsCallKey && observation.wsToken !== undefined) {
        wsCleanups.push({ key: observation.wsCallKey, token: observation.wsToken })
      }
      if (observation.quota) for (const window of observation.quota) windows.set(window.window, window)
    }
    return { skip, codex, accountId, limit, limitPromises, quota: sortQuota([...windows.values()]), wsCleanups }
  }

  const cleanupWs = (cleanups: Array<{ key: string; token: number }>) => {
    for (const cleanup of cleanups) {
      if (wsCalls.get(cleanup.key)?.token === cleanup.token) wsCalls.delete(cleanup.key)
    }
  }

  const postBatch = async (batch: TelemetryUsageEvent[]) => {
    if (typeof fetch !== "function") return false
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), INGEST_TIMEOUT_MS)
    timeout.unref?.()
    try {
      const response = await fetch(ingestURL, {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ events: batch }),
      })
      try {
        await response?.body?.cancel?.()
      } catch {
        // fail open
      }
      return true
    } catch {
      return false
    } finally {
      clearTimeout(timeout)
    }
  }

  const flushPending = async () => {
    if (flushing) return
    flushing = true
    try {
      while (queue.length) {
        const batch = queue.splice(0, MAX_BATCH)
        const ok = await postBatch(batch)
        if (!ok) break
      }
    } catch {
      // fail open
    } finally {
      flushing = false
      if (!stopped && queue.length) schedule()
    }
  }

  function schedule(delay = FLUSH_DELAY_MS) {
    if (stopped || timer) return
    timer = setTimeout(() => {
      timer = undefined
      void flushPending()
    }, delay)
    timer.unref?.()
  }

  const enqueue = (event: TelemetryUsageEvent) => {
    if (queue.length >= MAX_QUEUE) return
    queue.push(event)
    schedule(queue.length >= MAX_BATCH ? 0 : FLUSH_DELAY_MS)
  }

  const handleStepStarted = (event: TelemetryEvent) => {
    if (!isRecord(event.data)) return
    const sessionID = stringField(event.data, "sessionID")
    const assistantMessageID = stringField(event.data, "assistantMessageID")
    const model = modelOf(event.data.model)
    if (!sessionID || !assistantMessageID || !model) return
    // Providers this plugin registered for TRouter already go through TRouter: never report them as direct.
    if (routerProviders.has(model.providerID)) return
    const startedRaw = event.data.started
    const started =
      isFiniteNumber(startedRaw) && startedRaw >= 0
        ? startedRaw
        : isFiniteNumber(event.created) && event.created >= 0
          ? event.created
          : 0
    if (pendingSteps.size >= MAX_PENDING && !pendingSteps.has(assistantMessageID)) {
      const oldest = pendingSteps.keys().next().value
      if (oldest !== undefined) pendingSteps.delete(oldest)
    }
    pendingSteps.set(assistantMessageID, {
      sessionID,
      provider: model.providerID,
      model: model.id,
      startedAt: started,
    })
  }

  const handleStepTerminal = async (event: TelemetryEvent, failed: boolean) => {
    if (!isRecord(event.data)) return
    const sessionID = stringField(event.data, "sessionID")
    const assistantMessageID = stringField(event.data, "assistantMessageID")
    if (!sessionID || !assistantMessageID) return
    const started = pendingSteps.get(assistantMessageID)
    if (!started || started.sessionID !== sessionID) return
    pendingSteps.delete(assistantMessageID)

    if (isNonEmptyString(event.id)) {
      if (seen.has(event.id)) return
      addSeen(event.id)
    }

    const key = `${sessionID}\u0000${started.provider}\u0000${started.model}`
    const startedEpoch = normalizeEpochMs(started.startedAt)
    const endedEpoch = normalizeEpochMs(event.created)
    const observed = takeObservations(key, isFiniteNumber(started.startedAt) ? started.startedAt : 0, endedEpoch)
    if (observed?.wsCleanups?.length) cleanupWs(observed.wsCleanups)
    if (observed?.skip) return

    let limit = observed?.limit
    if (observed?.limitPromises?.length) {
      const resolved = await Promise.all(observed.limitPromises)
      for (const item of resolved) if (item) limit = item
    }

    const tokens = tokenNumbers(event.data.tokens)
    const finish = stringField(event.data, "finish")
    const status: TelemetryUsageEvent["status"] = failed || finish === "error" ? "error" : "ok"
    const provider =
      observed?.codex && started.provider === "openai" ? "codex" : started.provider
    const at = startedEpoch ?? endedEpoch ?? Math.round(Date.now())
    const durationMs =
      startedEpoch !== undefined && endedEpoch !== undefined && endedEpoch >= startedEpoch
        ? Math.min(MAX_COUNT, Math.max(0, Math.round(endedEpoch - startedEpoch)))
        : undefined

    const record: TelemetryUsageEvent = {
      id: isNonEmptyString(event.id) ? event.id : assistantMessageID,
      at,
      provider,
      model: started.model,
      ...tokens,
      status,
    }
    const accountId = observed?.accountId ?? options.providerAccounts?.get(provider)
    if (accountId) record.accountId = accountId
    if (durationMs !== undefined) record.durationMs = durationMs
    if (observed?.quota?.length) record.quota = observed.quota
    if (limit) record.limit = limit
    enqueue(record)
  }

  const handleEvent = async (event: TelemetryEvent) => {
    if (!event || typeof event.type !== "string") return
    if (event.type === "session.step.started") handleStepStarted(event)
    else if (event.type === "session.step.ended") await handleStepTerminal(event, false)
    else if (event.type === "session.step.failed") await handleStepTerminal(event, true)
  }

  const onHttpRequest = (event: TelemetryHttpEvent) => {
    try {
      if (event.kind !== "primary") return
      const model = modelOf(event.model)
      const key = observationKey(event.sessionID, model)
      if (!key || !model) return
      const now = Date.now()
      const skip = isRouterURL(event.request?.url, skipBases) || hasHeader(event.request?.headers, "x-trouter-model")
      const codex = model.providerID === "openai" && isCodexChatGPTURL(event.request?.url)
      const accountId = codex ? trimmedHeader(event.request?.headers, "chatgpt-account-id") : undefined
      if (skip || codex || accountId) {
        addObservation(key, {
          at: now,
          ...(skip ? { skip: true } : {}),
          ...(codex ? { codex: true } : {}),
          ...(accountId ? { accountId } : {}),
        })
      }
    } catch {
      // fail open
    }
  }

  const onHttpResponse = (event: TelemetryHttpEvent) => {
    try {
      if (event.kind !== "primary") return
      const response = event.response
      const model = modelOf(event.model)
      const key = observationKey(event.sessionID, model)
      if (!response || !key || !model) return
      const now = Date.now()
      const skip =
        isRouterURL(event.request?.url, skipBases) ||
        hasHeader(response.headers, "x-trouter-model") ||
        hasHeader(event.request?.headers, "x-trouter-model")
      const codex = model.providerID === "openai" && isCodexChatGPTURL(event.request?.url)
      const accountId = codex
        ? trimmedHeader(event.request?.headers, "chatgpt-account-id") ??
          trimmedHeader(response.headers, "chatgpt-account-id")
        : undefined

      let quota: TelemetryQuotaWindow[] = []
      if (model.providerID === "anthropic") quota = parseClaudeQuota(response.headers)
      else if (codex) quota = parseCodexHeaders(response.headers)

      let limitPromise: Promise<TelemetryLimit | undefined> | undefined
      if (model.providerID === GOOGLE_PROVIDER && GOOGLE_ERROR_STATUSES.has(response.status)) {
        // Google's provider plugin may rewrite the response; parsing both original and normalized
        // bodies handles either hook order. The bounded read runs detached so the hook never waits.
        limitPromise = readGoogleLimit(response, response.status, response.headers, now)
      }

      if (skip || codex || accountId || quota.length || limitPromise) {
        addObservation(key, {
          at: now,
          ...(skip ? { skip: true } : {}),
          ...(codex ? { codex: true } : {}),
          ...(accountId ? { accountId } : {}),
          ...(quota.length ? { quota } : {}),
          ...(limitPromise ? { limitPromise } : {}),
        })
      }
    } catch {
      // fail open
    }
  }

  const onWsHandshake = (event: TelemetryWsHandshakeEvent) => {
    try {
      if (event.kind !== "primary") return
      const model = modelOf(event.model)
      const key = observationKey(event.sessionID, model)
      if (!key || !model) return
      const now = Date.now()
      const skip = isRouterURL(event.url, skipBases) || hasHeader(event.headers, "x-trouter-model")
      const codex = model.providerID === "openai" && !skip && isCodexChatGPTURL(event.url)
      const accountId = codex ? trimmedHeader(event.headers, "chatgpt-account-id") : undefined
      const callKey = wsCallKey(event, model)
      const token = ++wsSequence
      setWsCall(callKey, {
        token,
        at: now,
        phase: "handshake",
        skip,
        codex,
        ...(accountId ? { accountId } : {}),
      })
      // Marks this handshake for step-relative cleanup even if no send/receive follows.
      addObservation(key, {
        at: now,
        ...(skip ? { skip: true } : {}),
        wsCallKey: callKey,
        wsToken: token,
      })
    } catch {
      // fail open
    }
  }

  const onWsSend = (event: TelemetryWsSendEvent) => {
    try {
      if (event.kind !== "primary") return
      const model = modelOf(event.model)
      const key = observationKey(event.sessionID, model)
      if (!key || !model) return
      const callKey = wsCallKey(event, model)
      const call = wsCalls.get(callKey)
      // Only this call's fresh handshake may attribute a WebSocket send. Reused sockets without a
      // matching handshake are never attributed to the wrong destination or account.
      if (!call || call.phase !== "handshake" || Date.now() - call.at > 5 * 60 * 1000) return
      call.phase = "active"
      if (!call.codex || call.skip) {
        wsCalls.delete(callKey)
        return
      }
      addObservation(key, {
        at: Date.now(),
        codex: true,
        ...(call.accountId ? { accountId: call.accountId } : {}),
        wsCallKey: callKey,
        wsToken: call.token,
      })
    } catch {
      // fail open
    }
  }

  const onWsReceive = (event: TelemetryWsReceiveEvent) => {
    try {
      if (event.kind !== "primary") return
      const model = modelOf(event.model)
      const key = observationKey(event.sessionID, model)
      if (!key || !model || model.providerID !== "openai" || typeof event.frame !== "string") return
      const callKey = wsCallKey(event, model)
      const call = wsCalls.get(callKey)
      // Codex quota notifications are used only for the active exchange whose exact ChatGPT handshake
      // and send were observed for this call. Shared/reused socket frames alone are ignored.
      if (!call || call.phase !== "active" || !call.codex || call.skip) return
      const quota = parseCodexRateLimitFrame(event.frame)
      if (quota.length) addObservation(key, { at: Date.now(), quota })
    } catch {
      // fail open
    }
  }

  const registerHook = async <Name extends keyof TelemetryHookMap>(
    name: Name,
    callback: (event: TelemetryHookMap[Name]) => void | Promise<void>,
  ) => {
    try {
      const registration = await context.session.hook(name, callback)
      if (registration && typeof (registration as { dispose?: unknown }).dispose === "function") {
        registrations.push(registration as { dispose?: () => unknown })
      }
    } catch {
      // fail open: a missing/broken hook must not break OpenCode
    }
  }

  await Promise.all([
    registerHook("http.request", onHttpRequest),
    registerHook("http.response", onHttpResponse),
    registerHook("experimental.ws.handshake", onWsHandshake),
    registerHook("experimental.ws.send", onWsSend),
    registerHook("experimental.ws.receive", onWsReceive),
  ])

  if (!stopped) {
    void (async () => {
      try {
        for await (const event of context.event.subscribe({ types: STEP_EVENT_TYPES, signal: abort.signal })) {
          if (stopped) break
          try {
            await handleEvent(event)
          } catch {
            // fail open
          }
        }
      } catch {
        // fail open
      }
    })()
  }

  return () => {
    if (stopped) return
    stopped = true
    abort.abort()
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
    for (const registration of registrations) {
      try {
        void Promise.resolve(registration.dispose?.()).catch(() => {})
      } catch {
        // fail open
      }
    }
    if (queue.length) void flushPending()
  }
}
