import test from "node:test"
import assert from "node:assert/strict"
import {
  registerTelemetry,
  type TelemetryContext,
  type TelemetryEvent,
  type TelemetryHookMap,
  type TelemetryOptions,
  type TelemetryUsageEvent,
} from "../src/telemetry.ts"

type HookHandler = (event: unknown) => void | Promise<void>

type FakeContext = {
  context: TelemetryContext
  stream: {
    push(event: TelemetryEvent): void
    close(): void
  }
  emitHook<Name extends keyof TelemetryHookMap>(name: Name, event: TelemetryHookMap[Name]): Promise<void>
}

function makeContext(): FakeContext {
  const handlers = new Map<string, HookHandler[]>()
  const queue: TelemetryEvent[] = []
  const waiters: Array<(result: IteratorResult<TelemetryEvent>) => void> = []
  let closed = false

  const iterable: AsyncIterable<TelemetryEvent> = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          const queued = queue.shift()
          if (queued) return Promise.resolve({ done: false as const, value: queued })
          if (closed) return Promise.resolve({ done: true as const, value: undefined })
          return new Promise<IteratorResult<TelemetryEvent>>((resolve) => waiters.push(resolve))
        },
        return() {
          closed = true
          for (const waiter of waiters.splice(0)) waiter({ done: true, value: undefined })
          return Promise.resolve({ done: true as const, value: undefined })
        },
      }
    },
  }

  const context: TelemetryContext = {
    session: {
      async hook(name, callback) {
        const list = handlers.get(name) ?? []
        list.push(callback as HookHandler)
        handlers.set(name, list)
        return {
          async dispose() {
            const current = handlers.get(name) ?? []
            handlers.set(
              name,
              current.filter((handler) => handler !== callback),
            )
          },
        }
      },
    },
    event: {
      subscribe() {
        return iterable
      },
    },
  }

  return {
    context,
    stream: {
      push(event) {
        const waiter = waiters.shift()
        if (waiter) waiter({ done: false, value: event })
        else queue.push(event)
      },
      close() {
        closed = true
        for (const waiter of waiters.splice(0)) waiter({ done: true, value: undefined })
      },
    },
    async emitHook(name, event) {
      for (const handler of [...(handlers.get(name) ?? [])]) await handler(event)
    },
  }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

async function waitFor(check: () => boolean, timeoutMs = 2500) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition")
    await new Promise<void>((resolve) => setTimeout(resolve, 1))
  }
}

type CapturedRequest = { url: string; init: RequestInit }

function installFetch(response?: (request: CapturedRequest) => Promise<Response> | Response) {
  const original = globalThis.fetch
  const requests: CapturedRequest[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = { url: String(input), init: init ?? {} }
    requests.push(request)
    if (response) return await response(request)
    return new Response("{}", { status: 200 })
  }) as typeof fetch
  return {
    requests,
    restore() {
      globalThis.fetch = original
    },
  }
}

function requestHeaders(values: Record<string, string> = {}) {
  return new Headers(values)
}

const recentStart = () => Date.now() - 1000
const futureEnd = () => Date.now() + 1000

function startedEvent(options: {
  sessionID?: string
  assistantMessageID: string
  providerID?: string
  modelID?: string
  started: number
  id?: string
}) {
  return {
    id: options.id ?? `evt_start_${options.assistantMessageID}`,
    created: options.started + 1,
    type: "session.step.started",
    data: {
      sessionID: options.sessionID ?? "ses_1",
      assistantMessageID: options.assistantMessageID,
      agent: "build",
      model: {
        providerID: options.providerID ?? "anthropic",
        id: options.modelID ?? "claude-sonnet-x",
      },
      started: options.started,
    },
  } satisfies TelemetryEvent
}

function endedEvent(options: {
  sessionID?: string
  assistantMessageID: string
  created: number
  finish?: string
  tokens?: unknown
  id?: string
}) {
  return {
    id: options.id ?? `evt_end_${options.assistantMessageID}`,
    created: options.created,
    type: "session.step.ended",
    data: {
      sessionID: options.sessionID ?? "ses_1",
      assistantMessageID: options.assistantMessageID,
      finish: options.finish ?? "stop",
      cost: 0,
      tokens: options.tokens ?? {
        input: 0,
        output: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
    },
  } satisfies TelemetryEvent
}

function failedEvent(options: {
  sessionID?: string
  assistantMessageID: string
  created: number
  tokens?: unknown
  id?: string
}) {
  return {
    id: options.id ?? `evt_fail_${options.assistantMessageID}`,
    created: options.created,
    type: "session.step.failed",
    data: {
      sessionID: options.sessionID ?? "ses_1",
      assistantMessageID: options.assistantMessageID,
      error: { type: "provider", message: "boom" },
      ...(options.tokens === undefined ? {} : { tokens: options.tokens }),
    },
  } satisfies TelemetryEvent
}

async function setup(options?: Partial<TelemetryOptions>) {
  const fake = makeContext()
  const fetchStub = installFetch()
  const dispose = await registerTelemetry(fake.context, {
    baseURL: "http://127.0.0.1:20128/v1",
    key: "k_test",
    routerURLs: ["http://127.0.0.1:20128/v1", "https://router.example/v1"],
    ...options,
  })
  return { ...fake, dispose, ...fetchStub }
}

function postedEvents(request: CapturedRequest): TelemetryUsageEvent[] {
  const body = JSON.parse(String(request.init.body)) as { events: TelemetryUsageEvent[] }
  return body.events
}

test("joins durable step events and posts token counts with the dedicated key", async () => {
  const h = await setup()
  try {
    const started = Date.now() - 10_000
    const created = started + 1234
    h.stream.push(startedEvent({ assistantMessageID: "msg_1", started }))
    h.stream.push(
      endedEvent({
        assistantMessageID: "msg_1",
        created,
        tokens: { input: 10, output: 20, reasoning: 3, cache: { read: 4, write: 5 } },
      }),
    )
    await tick()
    h.dispose()
    await waitFor(() => h.requests.length === 1)

    const request = h.requests[0]!
    assert.equal(request.url, "http://127.0.0.1:20128/v1/trouter/usage/ingest")
    assert.equal(request.init.method, "POST")
    assert.equal(request.init.redirect, "error")
    assert.ok(request.init.signal instanceof AbortSignal)
    assert.deepEqual(request.init.headers, {
      Authorization: "Bearer k_test",
      "Content-Type": "application/json",
    })
    assert.deepEqual(postedEvents(request), [
      {
        id: "evt_end_msg_1",
        at: started,
        provider: "anthropic",
        model: "claude-sonnet-x",
        input: 19,
        output: 20,
        cached: 4,
        cacheWrite: 5,
        reasoning: 3,
        status: "ok",
        durationMs: 1234,
      },
    ])
  } finally {
    h.dispose()
    h.restore()
  }
})

test("failed steps report status error and missing tokens as zero", async () => {
  const h = await setup()
  try {
    const started = Date.now() - 10_000
    h.stream.push(startedEvent({ assistantMessageID: "msg_fail", started }))
    h.stream.push(failedEvent({ assistantMessageID: "msg_fail", created: started + 42 }))
    await tick()
    h.dispose()
    await waitFor(() => h.requests.length === 1)

    const [event] = postedEvents(h.requests[0]!)
    assert.equal(event?.status, "error")
    assert.equal(event?.durationMs, 42)
    assert.equal(event?.input, 0)
    assert.equal(event?.output, 0)
    assert.equal(event?.cached, 0)
    assert.equal(event?.cacheWrite, 0)
    assert.equal(event?.reasoning, 0)
  } finally {
    h.dispose()
    h.restore()
  }
})

test("rounds and clamps integer counts and duration to the ingest schema", async () => {
  const h = await setup()
  try {
    const started = Math.floor(Date.now()) - 10_000
    const created = started + 12.9
    h.stream.push(startedEvent({ assistantMessageID: "msg_round", started }))
    h.stream.push(
      endedEvent({
        assistantMessageID: "msg_round",
        created,
        tokens: {
          input: 10.6,
          output: -5,
          reasoning: 1.4,
          cache: { read: 9_999_999_999.2, write: 0.5 },
        },
      }),
    )
    await tick()
    h.dispose()
    await waitFor(() => h.requests.length === 1)

    const [event] = postedEvents(h.requests[0]!)
    assert.equal(event?.at, started)
    assert.equal(event?.durationMs, 13)
    assert.equal(event?.input, 1_000_000_000)
    assert.equal(event?.output, 0)
    assert.equal(event?.reasoning, 1)
    assert.equal(event?.cached, 1_000_000_000)
    assert.equal(event?.cacheWrite, 1)
  } finally {
    h.dispose()
    h.restore()
  }
})

test("skips exact router origin/path and x-trouter-model responses without double counting", async () => {
  const h = await setup()
  try {
    // TRouter origin + /v1 path prefix: skipped.
    h.stream.push(
      startedEvent({ sessionID: "ses_router", assistantMessageID: "msg_router", started: recentStart() }),
    )
    await h.emitHook("http.request", {
      sessionID: "ses_router",
      kind: "primary",
      model: { providerID: "anthropic", id: "claude-sonnet-x" },
      request: {
        url: "http://127.0.0.1:20128/v1/chat/completions",
        headers: requestHeaders({ Authorization: "Bearer provider-secret" }),
      },
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_router", assistantMessageID: "msg_router", created: futureEnd() }),
    )
    await tick()

    // Similar path on another version is not the router base: report.
    h.stream.push(startedEvent({ sessionID: "ses_v10", assistantMessageID: "msg_v10", started: recentStart() }))
    h.stream.push(endedEvent({ sessionID: "ses_v10", assistantMessageID: "msg_v10", created: futureEnd() }))
    await tick()

    // Response marked by TRouter: skipped.
    h.stream.push(
      startedEvent({ sessionID: "ses_header", assistantMessageID: "msg_header", started: recentStart() }),
    )
    await h.emitHook("http.response", {
      sessionID: "ses_header",
      kind: "primary",
      model: { providerID: "anthropic", id: "claude-sonnet-x" },
      request: {
        url: "http://127.0.0.1:20129/v1/messages",
        headers: requestHeaders(),
      },
      response: new Response("{}", { status: 200, headers: { "x-trouter-model": "claude-sonnet-x" } }),
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_header", assistantMessageID: "msg_header", created: futureEnd() }),
    )
    await tick()

    // Direct provider call with no skip signal.
    h.stream.push(
      startedEvent({ sessionID: "ses_direct", assistantMessageID: "msg_direct", started: recentStart() }),
    )
    await h.emitHook("http.request", {
      sessionID: "ses_direct",
      kind: "primary",
      model: { providerID: "anthropic", id: "claude-sonnet-x" },
      request: {
        url: "http://127.0.0.1:20128/v10/chat/completions",
        headers: requestHeaders({ Authorization: "Bearer provider-secret" }),
      },
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_direct", assistantMessageID: "msg_direct", created: futureEnd() }),
    )
    await tick()

    h.dispose()
    await waitFor(() => h.requests.length > 0)
    const events = h.requests.flatMap(postedEvents)
    assert.deepEqual(
      events.map((event) => event.id),
      ["evt_end_msg_v10", "evt_end_msg_direct"],
    )
    assert.ok(!JSON.stringify(events).includes("provider-secret"))
  } finally {
    h.dispose()
    h.restore()
  }
})

test("reads allowlisted Claude HTTP quota headers only", async () => {
  const h = await setup()
  try {
    const reset5h = 1_800_000_300
    const reset7d = 1_800_600_000
    const resetOI = 1_800_700_000
    const accessed: string[] = []
    const responseHeaders = new Proxy(
      new Headers({
        "anthropic-ratelimit-unified-5h-utilization": "0.42",
        "anthropic-ratelimit-unified-5h-reset": String(reset5h),
        "anthropic-ratelimit-unified-7d-utilization": "0.8",
        "anthropic-ratelimit-unified-7d-reset": String(reset7d),
        "anthropic-ratelimit-unified-7d_oi-status": "rejected",
        "anthropic-ratelimit-unified-7d_oi-reset": String(resetOI),
        "anthropic-ratelimit-unified-5h-limit": "999",
        authorization: "Bearer response-secret",
      }),
      {
        get(target, property, receiver) {
          if (property === "get") {
            return (name: string) => {
              accessed.push(name)
              return target.get(name)
            }
          }
          return Reflect.get(target, property, receiver)
        },
      },
    )
    const response = {
      status: 200,
      headers: responseHeaders,
      clone() {
        throw new Error("success body must not be read")
      },
    }

    h.stream.push(
      startedEvent({
        sessionID: "ses_claude",
        assistantMessageID: "msg_claude",
        providerID: "anthropic",
        modelID: "claude-x",
        started: recentStart(),
      }),
    )
    await h.emitHook("http.response", {
      sessionID: "ses_claude",
      kind: "primary",
      model: { providerID: "anthropic", id: "claude-x" },
      request: {
        url: "https://api.anthropic.com/v1/messages",
        headers: requestHeaders({ Authorization: "Bearer provider-secret", "x-request-id": "r1" }),
      },
      response,
    })
    h.stream.push(endedEvent({ sessionID: "ses_claude", assistantMessageID: "msg_claude", created: futureEnd() }))
    await tick()
    h.dispose()
    await waitFor(() => h.requests.length === 1)

    const [event] = postedEvents(h.requests[0]!)
    assert.deepEqual(event?.quota, [
      { window: "5h", used: 0.42, resetAt: reset5h * 1000 },
      { window: "7d", used: 0.8, resetAt: reset7d * 1000 },
      { window: "7d_oi", used: 1, resetAt: resetOI * 1000 },
    ])
    assert.ok(!accessed.some((name) => /auth|secret|cookie/i.test(name)))
    assert.ok(!JSON.stringify(event).includes("response-secret"))
    assert.ok(!JSON.stringify(event).includes("provider-secret"))
  } finally {
    h.dispose()
    h.restore()
  }
})

test("classifies exact ChatGPT HTTP transport as codex with account id and bracketed model", async () => {
  const h = await setup()
  try {
    const resetPrimary = 1_800_000_300
    const resetSecondary = 1_800_600_000
    const modelID = "gpt-6-codex[1m]"
    h.stream.push(
      startedEvent({
        sessionID: "ses_codex_http",
        assistantMessageID: "msg_codex_http",
        providerID: "openai",
        modelID,
        started: recentStart(),
      }),
    )
    await h.emitHook("http.request", {
      sessionID: "ses_codex_http",
      kind: "primary",
      model: { providerID: "openai", id: modelID },
      request: {
        url: "https://chatgpt.com/backend-api/codex/responses",
        headers: requestHeaders({
          Authorization: "Bearer provider-secret",
          "chatgpt-account-id": "acct_http",
        }),
      },
    })
    await h.emitHook("http.response", {
      sessionID: "ses_codex_http",
      kind: "primary",
      model: { providerID: "openai", id: modelID },
      request: {
        url: "https://chatgpt.com/backend-api/codex/responses",
        headers: requestHeaders({
          Authorization: "Bearer provider-secret",
          "chatgpt-account-id": "acct_http",
        }),
      },
      response: new Response("{}", {
        status: 200,
        headers: {
          "x-codex-primary-window-minutes": "300",
          "x-codex-primary-used-percent": "12.5",
          "x-codex-primary-reset-at": String(resetPrimary),
          "x-codex-secondary-window-minutes": "10080",
          "x-codex-secondary-used-percent": "100",
          "x-codex-secondary-reset-at": String(resetSecondary),
          "x-codex-primary-limit": "not exported",
        },
      }),
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_codex_http", assistantMessageID: "msg_codex_http", created: futureEnd() }),
    )
    await tick()
    h.dispose()
    await waitFor(() => h.requests.length === 1)

    const [event] = postedEvents(h.requests[0]!)
    assert.equal(event?.provider, "codex")
    assert.equal(event?.model, modelID)
    assert.equal(event?.accountId, "acct_http")
    assert.deepEqual(event?.quota, [
      { window: "5h", used: 0.125, resetAt: resetPrimary * 1000 },
      { window: "7d", used: 1, resetAt: resetSecondary * 1000 },
    ])
    assert.ok(!JSON.stringify(event).includes("provider-secret"))
  } finally {
    h.dispose()
    h.restore()
  }
})

test("preserves OpenAI API key calls as openai without codex account or quota attribution", async () => {
  const h = await setup()
  try {
    const modelID = "gpt-6-api"
    h.stream.push(
      startedEvent({
        sessionID: "ses_openai_api",
        assistantMessageID: "msg_openai_api",
        providerID: "openai",
        modelID,
        started: recentStart(),
      }),
    )
    await h.emitHook("http.request", {
      sessionID: "ses_openai_api",
      kind: "primary",
      model: { providerID: "openai", id: modelID },
      request: {
        url: "https://api.openai.com/v1/responses",
        headers: requestHeaders({
          Authorization: "Bearer sk-secret",
          "chatgpt-account-id": "acct_must_not_attach",
        }),
      },
    })
    await h.emitHook("http.response", {
      sessionID: "ses_openai_api",
      kind: "primary",
      model: { providerID: "openai", id: modelID },
      request: {
        url: "https://api.openai.com/v1/responses",
        headers: requestHeaders({
          Authorization: "Bearer sk-secret",
          "chatgpt-account-id": "acct_must_not_attach",
        }),
      },
      response: new Response("{}", {
        status: 200,
        headers: {
          "x-codex-primary-window-minutes": "300",
          "x-codex-primary-used-percent": "12.5",
          "x-codex-primary-reset-at": "1800000300",
        },
      }),
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_openai_api", assistantMessageID: "msg_openai_api", created: futureEnd() }),
    )
    await tick()
    h.dispose()
    await waitFor(() => h.requests.length === 1)

    const [event] = postedEvents(h.requests[0]!)
    assert.equal(event?.provider, "openai")
    assert.equal(event?.accountId, undefined)
    assert.equal(event?.quota, undefined)
    assert.ok(!JSON.stringify(event).includes("sk-secret"))
    assert.ok(!JSON.stringify(event).includes("acct_must_not_attach"))
  } finally {
    h.dispose()
    h.restore()
  }
})

test("observes direct Codex WebSocket account id and verified rate limit frames", async () => {
  const h = await setup()
  try {
    const modelID = "gpt-6-codex"
    const resetPrimary = 1_800_000_300
    const resetSecondary = 1_800_600_000
    const model = { providerID: "openai", id: modelID }
    const scope = { sessionID: "ses_ws", model, agent: "build", kind: "primary" as const }
    h.stream.push(
      startedEvent({
        sessionID: "ses_ws",
        assistantMessageID: "msg_ws",
        providerID: "openai",
        modelID,
        started: recentStart(),
      }),
    )
    await h.emitHook("experimental.ws.handshake", {
      ...scope,
      url: "wss://chatgpt.com/backend-api/codex/responses",
      headers: {
        authorization: "Bearer provider-secret",
        "chatgpt-account-id": "acct_123",
        "x-codex-beta-features": "remote_compaction_v2",
      },
    })
    await h.emitHook("experimental.ws.send", scope)
    const frame = (payload: unknown) => ({ ...scope, frame: JSON.stringify(payload) })
    await h.emitHook(
      "experimental.ws.receive",
      frame({
        type: "codex.rate_limits",
        rate_limits: {
          primary: {
            used_percent: 25,
            window_minutes: 300,
            resets_at: resetPrimary,
          },
          secondary: {
            used_percent: 50,
            limit_window_seconds: 604800,
            reset_at: resetSecondary,
          },
        },
      }),
    )
    // Empty/malformed notifications must not clear or invent quota.
    await h.emitHook("experimental.ws.receive", frame({ type: "codex.rate_limits" }))
    await h.emitHook("experimental.ws.receive", {
      ...scope,
      frame: "not json codex.rate_limits",
    })
    h.stream.push(endedEvent({ sessionID: "ses_ws", assistantMessageID: "msg_ws", created: futureEnd() }))
    await tick()
    h.dispose()
    await waitFor(() => h.requests.length === 1)

    const [event] = postedEvents(h.requests[0]!)
    assert.equal(event?.provider, "codex")
    assert.equal(event?.accountId, "acct_123")
    assert.deepEqual(event?.quota, [
      { window: "5h", used: 0.25, resetAt: resetPrimary * 1000 },
      { window: "7d", used: 0.5, resetAt: resetSecondary * 1000 },
    ])
    const wire = JSON.stringify(postedEvents(h.requests[0]!))
    assert.ok(!wire.includes("provider-secret"))
    assert.ok(!wire.includes("Bearer"))
  } finally {
    h.dispose()
    h.restore()
  }
})

test("ignores WS codex quota without this call's exact handshake and send", async () => {
  const h = await setup()
  try {
    const modelID = "gpt-6-codex"
    const model = { providerID: "openai", id: modelID }
    const frame = (sessionID: string, agent = "build", kind = "primary") => ({
      sessionID,
      model,
      agent,
      kind,
      frame: JSON.stringify({
        type: "codex.rate_limits",
        rate_limits: {
          primary: { used_percent: 25, window_minutes: 300, resets_at: 1_800_000_300 },
        },
      }),
    })

    // Non-Codex OpenAI WebSocket destination: never codex.
    const scopeApi = { sessionID: "ses_ws_api", model, agent: "build", kind: "primary" }
    h.stream.push(
      startedEvent({
        sessionID: "ses_ws_api",
        assistantMessageID: "msg_ws_api",
        providerID: "openai",
        modelID,
        started: recentStart(),
      }),
    )
    await h.emitHook("experimental.ws.handshake", {
      ...scopeApi,
      url: "wss://api.openai.com/v1/responses",
      headers: { authorization: "Bearer sk-secret", "chatgpt-account-id": "acct_bad" },
    })
    await h.emitHook("experimental.ws.send", scopeApi)
    await h.emitHook("experimental.ws.receive", frame("ses_ws_api"))
    h.stream.push(endedEvent({ sessionID: "ses_ws_api", assistantMessageID: "msg_ws_api", created: futureEnd() }))
    await tick()

    // Reused socket with no handshake for this call: send/frame ignored.
    const scopeNone = { sessionID: "ses_ws_none", model, agent: "build", kind: "primary" }
    h.stream.push(
      startedEvent({
        sessionID: "ses_ws_none",
        assistantMessageID: "msg_ws_none",
        providerID: "openai",
        modelID,
        started: recentStart(),
      }),
    )
    await h.emitHook("experimental.ws.send", scopeNone)
    await h.emitHook("experimental.ws.receive", frame("ses_ws_none"))
    h.stream.push(endedEvent({ sessionID: "ses_ws_none", assistantMessageID: "msg_ws_none", created: futureEnd() }))
    await tick()

    // Codex handshake without ws.send: frame and account are not attributed.
    const scopeNoSend = { sessionID: "ses_ws_nosend", model, agent: "build", kind: "primary" }
    h.stream.push(
      startedEvent({
        sessionID: "ses_ws_nosend",
        assistantMessageID: "msg_ws_nosend",
        providerID: "openai",
        modelID,
        started: recentStart(),
      }),
    )
    await h.emitHook("experimental.ws.handshake", {
      ...scopeNoSend,
      url: "wss://chatgpt.com/backend-api/codex/responses",
      headers: { authorization: "Bearer provider-secret", "chatgpt-account-id": "acct_nosend" },
    })
    await h.emitHook("experimental.ws.receive", frame("ses_ws_nosend"))
    h.stream.push(
      endedEvent({ sessionID: "ses_ws_nosend", assistantMessageID: "msg_ws_nosend", created: futureEnd() }),
    )
    await tick()

    h.dispose()
    await waitFor(() => h.requests.length === 1)
    const events = postedEvents(h.requests[0]!)
    assert.equal(events.length, 3)
    for (const event of events) {
      assert.equal(event.provider, "openai")
      assert.equal(event.accountId, undefined)
      assert.equal(event.quota, undefined)
    }
  } finally {
    h.dispose()
    h.restore()
  }
})

test("ignores non-primary HTTP and WS hooks", async () => {
  const h = await setup()
  try {
    // Auxiliary Claude HTTP call.
    h.stream.push(
      startedEvent({
        sessionID: "ses_aux_http",
        assistantMessageID: "msg_aux_http",
        providerID: "anthropic",
        modelID: "claude-x",
        started: recentStart(),
      }),
    )
    await h.emitHook("http.response", {
      sessionID: "ses_aux_http",
      kind: "title",
      model: { providerID: "anthropic", id: "claude-x" },
      request: {
        url: "https://api.anthropic.com/v1/messages",
        headers: requestHeaders(),
      },
      response: new Response("{}", {
        status: 200,
        headers: {
          "anthropic-ratelimit-unified-5h-utilization": "0.5",
          "anthropic-ratelimit-unified-5h-reset": "1800000300",
        },
      }),
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_aux_http", assistantMessageID: "msg_aux_http", created: futureEnd() }),
    )
    await tick()

    // Auxiliary Codex HTTP call.
    h.stream.push(
      startedEvent({
        sessionID: "ses_aux_codex_http",
        assistantMessageID: "msg_aux_codex_http",
        providerID: "openai",
        modelID: "gpt-6-codex",
        started: recentStart(),
      }),
    )
    await h.emitHook("http.request", {
      sessionID: "ses_aux_codex_http",
      kind: "compaction",
      model: { providerID: "openai", id: "gpt-6-codex" },
      request: {
        url: "https://chatgpt.com/backend-api/codex/responses",
        headers: requestHeaders({ "chatgpt-account-id": "acct_aux" }),
      },
    })
    await h.emitHook("http.response", {
      sessionID: "ses_aux_codex_http",
      kind: "compaction",
      model: { providerID: "openai", id: "gpt-6-codex" },
      request: {
        url: "https://chatgpt.com/backend-api/codex/responses",
        headers: requestHeaders({ "chatgpt-account-id": "acct_aux" }),
      },
      response: new Response("{}", {
        status: 200,
        headers: {
          "x-codex-primary-window-minutes": "300",
          "x-codex-primary-used-percent": "12.5",
          "x-codex-primary-reset-at": "1800000300",
        },
      }),
    })
    h.stream.push(
      endedEvent({
        sessionID: "ses_aux_codex_http",
        assistantMessageID: "msg_aux_codex_http",
        created: futureEnd(),
      }),
    )
    await tick()

    // Auxiliary Codex WS call.
    const model = { providerID: "openai", id: "gpt-6-codex" }
    const scope = {
      sessionID: "ses_aux_ws",
      model,
      agent: "build",
      kind: "generate" as const,
    }
    h.stream.push(
      startedEvent({
        sessionID: "ses_aux_ws",
        assistantMessageID: "msg_aux_ws",
        providerID: "openai",
        modelID: "gpt-6-codex",
        started: recentStart(),
      }),
    )
    await h.emitHook("experimental.ws.handshake", {
      ...scope,
      url: "wss://chatgpt.com/backend-api/codex/responses",
      headers: { "chatgpt-account-id": "acct_aux_ws" },
    })
    await h.emitHook("experimental.ws.send", scope)
    await h.emitHook("experimental.ws.receive", {
      ...scope,
      frame: JSON.stringify({
        type: "codex.rate_limits",
        rate_limits: {
          primary: { used_percent: 25, window_minutes: 300, resets_at: 1_800_000_300 },
        },
      }),
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_aux_ws", assistantMessageID: "msg_aux_ws", created: futureEnd() }),
    )
    await tick()

    h.dispose()
    await waitFor(() => h.requests.length === 1)
    const events = postedEvents(h.requests[0]!)
    assert.equal(events.length, 3)
    assert.equal(events[0]?.provider, "anthropic")
    assert.equal(events[0]?.quota, undefined)
    assert.equal(events[1]?.provider, "openai")
    assert.equal(events[1]?.accountId, undefined)
    assert.equal(events[1]?.quota, undefined)
    assert.equal(events[2]?.provider, "openai")
    assert.equal(events[2]?.accountId, undefined)
    assert.equal(events[2]?.quota, undefined)
  } finally {
    h.dispose()
    h.restore()
  }
})

test("maps Google original and normalized allowance/burst errors without reading success bodies", async () => {
  const h = await setup()
  try {
    const model = { providerID: "google-ai-plan", id: "gemini-4-hydrogen" }
    const requestUrl = "https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota"

    // Success response: never clone/read body.
    let cloneCalls = 0
    const successResponse = {
      status: 200,
      headers: new Headers(),
      clone() {
        cloneCalls += 1
        return new Response("prompt leak", { status: 200 })
      },
    }
    h.stream.push(
      startedEvent({
        sessionID: "ses_google_ok",
        assistantMessageID: "msg_google_ok",
        providerID: model.providerID,
        modelID: model.id,
        started: recentStart(),
      }),
    )
    await h.emitHook("http.response", {
      sessionID: "ses_google_ok",
      kind: "primary",
      model,
      request: { url: requestUrl, headers: requestHeaders({ Authorization: "Bearer provider-secret" }) },
      response: successResponse,
    })
    h.stream.push(endedEvent({ sessionID: "ses_google_ok", assistantMessageID: "msg_google_ok", created: futureEnd() }))
    await tick()
    assert.equal(cloneCalls, 0)

    // Original Google body with RetryInfo/QuotaFailure.
    const originalAllowanceBefore = Date.now()
    h.stream.push(
      startedEvent({
        sessionID: "ses_google_original",
        assistantMessageID: "msg_google_original",
        providerID: model.providerID,
        modelID: model.id,
        started: recentStart(),
      }),
    )
    await h.emitHook("http.response", {
      sessionID: "ses_google_original",
      kind: "primary",
      model,
      request: { url: requestUrl, headers: requestHeaders() },
      response: new Response(
        JSON.stringify({
          error: {
            code: 429,
            message: "Please retry in 5h18m.",
            status: "RESOURCE_EXHAUSTED",
            details: [
              { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "19080s" },
              {
                "@type": "type.googleapis.com/google.rpc.QuotaFailure",
                violations: [{ quotaId: "GenerateRequestsPer30Days", quotaValue: "1" }],
              },
            ],
          },
        }),
        { status: 429 },
      ),
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_google_original", assistantMessageID: "msg_google_original", created: futureEnd() }),
    )
    await tick()

    // Provider plugin normalized allowance response (status 402, rewrite message only).
    const normalizedAllowanceBefore = Date.now()
    h.stream.push(
      startedEvent({
        sessionID: "ses_google_normalized",
        assistantMessageID: "msg_google_normalized",
        providerID: model.providerID,
        modelID: model.id,
        started: recentStart(),
      }),
    )
    await h.emitHook("http.response", {
      sessionID: "ses_google_normalized",
      kind: "primary",
      model,
      request: { url: requestUrl, headers: requestHeaders() },
      response: new Response(
        JSON.stringify({
          error: {
            message:
              "You've reached your monthly Google AI Ultra allowance in third-party apps. It resets in 5h 18m. Switch to a Gemini API key.",
          },
        }),
        { status: 402 },
      ),
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_google_normalized", assistantMessageID: "msg_google_normalized", created: futureEnd() }),
    )
    await tick()

    // Provider plugin normalized burst response.
    const burstBefore = Date.now()
    h.stream.push(
      startedEvent({
        sessionID: "ses_google_burst",
        assistantMessageID: "msg_google_burst",
        providerID: model.providerID,
        modelID: model.id,
        started: recentStart(),
      }),
    )
    await h.emitHook("http.response", {
      sessionID: "ses_google_burst",
      kind: "primary",
      model,
      request: { url: requestUrl, headers: requestHeaders() },
      response: new Response(
        JSON.stringify({ error: { message: "Google is limiting requests right now. Retrying shortly." } }),
        { status: 429, headers: { "retry-after": "15" } },
      ),
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_google_burst", assistantMessageID: "msg_google_burst", created: futureEnd() }),
    )
    await tick()

    // Ambiguous eligibility/upgrade error: false negative, no limit.
    h.stream.push(
      startedEvent({
        sessionID: "ses_google_none",
        assistantMessageID: "msg_google_none",
        providerID: model.providerID,
        modelID: model.id,
        started: recentStart(),
      }),
    )
    await h.emitHook("http.response", {
      sessionID: "ses_google_none",
      kind: "primary",
      model,
      request: { url: requestUrl, headers: requestHeaders() },
      response: new Response(JSON.stringify({ error: { message: "Please upgrade your tier." } }), { status: 400 }),
    })
    h.stream.push(
      endedEvent({ sessionID: "ses_google_none", assistantMessageID: "msg_google_none", created: futureEnd() }),
    )
    await tick()

    h.dispose()
    await waitFor(() => h.requests.length === 1)
    const events = postedEvents(h.requests[0]!)
    assert.equal(events.length, 5)
    assert.equal(events[0]?.limit, undefined)

    assert.equal(events[1]?.limit?.kind, "allowance")
    const originalReset = Number(events[1]?.limit?.resetAt)
    assert.ok(originalReset >= originalAllowanceBefore + 19080_000 && originalReset <= Date.now() + 19080_000 + 1000)

    assert.equal(events[2]?.limit?.kind, "allowance")
    const normalizedReset = Number(events[2]?.limit?.resetAt)
    assert.ok(
      normalizedReset >= normalizedAllowanceBefore + 19080_000 &&
        normalizedReset <= Date.now() + 19080_000 + 1000,
    )

    assert.equal(events[3]?.limit?.kind, "burst")
    const burstReset = Number(events[3]?.limit?.resetAt)
    assert.ok(burstReset >= burstBefore + 15_000 && burstReset <= Date.now() + 15_000 + 1000)

    assert.equal(events[4]?.limit, undefined)
    const wire = JSON.stringify(events)
    assert.ok(!wire.includes("prompt leak"))
    assert.ok(!wire.includes("provider-secret"))
    assert.ok(!wire.includes("You've reached your monthly"))
    assert.ok(!wire.includes("Please retry in"))
  } finally {
    h.dispose()
    h.restore()
  }
})

test("Google error hook does not block on an unbounded error body", async () => {
  const h = await setup()
  try {
    const model = { providerID: "google-ai-plan", id: "gemini-4-hydrogen" }
    const hangingBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"error":{"message":"rate limit'))
      },
    })
    h.stream.push(
      startedEvent({
        sessionID: "ses_google_hang",
        assistantMessageID: "msg_google_hang",
        providerID: model.providerID,
        modelID: model.id,
        started: recentStart(),
      }),
    )
    const started = Date.now()
    await h.emitHook("http.response", {
      sessionID: "ses_google_hang",
      kind: "primary",
      model,
      request: {
        url: "https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota",
        headers: requestHeaders(),
      },
      response: new Response(hangingBody, { status: 429 }),
    })
    assert.ok(Date.now() - started < 50, "response hook must not wait for the error body")
    h.stream.push(
      endedEvent({ sessionID: "ses_google_hang", assistantMessageID: "msg_google_hang", created: futureEnd() }),
    )
    await tick()
    // Bounded body read gives up, then the step record is queued.
    await new Promise<void>((resolve) => setTimeout(resolve, 300))
    h.dispose()
    await waitFor(() => h.requests.length === 1, 1500)
    assert.equal(postedEvents(h.requests[0]!).length, 1)
  } finally {
    h.dispose()
    h.restore()
  }
})

test("POST cancels response body and uses redirect:error and an abort signal", async () => {
  const original = globalThis.fetch
  let cancelled = false
  let captured: CapturedRequest | undefined
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    captured = { url: String(input), init: init ?? {} }
    return {
      ok: true,
      body: {
        cancel: async () => {
          cancelled = true
        },
      },
    } as unknown as Response
  }) as typeof fetch
  const fake = makeContext()
  const dispose = await registerTelemetry(fake.context, {
    baseURL: "http://127.0.0.1:20128/v1",
    key: "k_test",
    routerURLs: ["http://127.0.0.1:20128/v1"],
  })
  try {
    const started = Date.now() - 10_000
    fake.stream.push(startedEvent({ assistantMessageID: "msg_cancel", started }))
    fake.stream.push(endedEvent({ assistantMessageID: "msg_cancel", created: started + 10 }))
    await tick()
    dispose()
    await waitFor(() => captured !== undefined)
    assert.equal(captured?.init.redirect, "error")
    assert.ok(captured?.init.signal instanceof AbortSignal)
    await waitFor(() => cancelled)
  } finally {
    dispose()
    globalThis.fetch = original
  }
})

test("TRouter ingest failure never blocks or fails observed hooks", async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error("trouter down")
  }) as typeof fetch
  const fake = makeContext()
  const dispose = await registerTelemetry(fake.context, {
    baseURL: "http://127.0.0.1:20128/v1",
    key: "k_test",
    routerURLs: ["http://127.0.0.1:20128/v1"],
  })
  try {
    fake.stream.push(startedEvent({ assistantMessageID: "msg_down", started: recentStart() }))
    const hookStarted = Date.now()
    await fake.emitHook("http.response", {
      sessionID: "ses_1",
      kind: "primary",
      model: { providerID: "anthropic", id: "claude-sonnet-x" },
      request: {
        url: "https://api.anthropic.com/v1/messages",
        headers: requestHeaders({ Authorization: "Bearer provider-secret" }),
      },
      response: new Response("{}", {
        status: 200,
        headers: {
          "anthropic-ratelimit-unified-5h-utilization": "0.1",
          "anthropic-ratelimit-unified-5h-reset": "1800000300",
        },
      }),
    })
    assert.ok(Date.now() - hookStarted < 50)
    fake.stream.push(endedEvent({ assistantMessageID: "msg_down", created: futureEnd() }))
    await tick()
    const before = Date.now()
    dispose()
    assert.ok(Date.now() - before < 50)
    await tick()
  } finally {
    dispose()
    globalThis.fetch = original
  }
})

test("bounds queued records and sends batches of at most 100", async () => {
  const h = await setup()
  try {
    const started = Date.now() - 10_000
    for (let index = 0; index < 650; index++) {
      h.stream.push(startedEvent({ assistantMessageID: `msg_${index}`, started: started + index }))
      h.stream.push(endedEvent({ assistantMessageID: `msg_${index}`, created: started + index + 1 }))
    }
    await tick()
    h.dispose()
    await waitFor(() => h.requests.length > 0)
    await tick()
    const batches = h.requests.map(postedEvents)
    assert.ok(batches.every((batch) => batch.length <= 100))
    const total = batches.reduce((sum, batch) => sum + batch.length, 0)
    assert.ok(total > 0 && total <= 500)
  } finally {
    h.dispose()
    h.restore()
  }
})

test("never reports steps on providers registered for TRouter", async () => {
  const posts: unknown[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => { posts.push(JSON.parse(init?.body ?? "{}")); return new Response("{}") }) as typeof fetch
  let emit: ((event: unknown) => void) | undefined
  const events = { [Symbol.asyncIterator]() { return { next: () => new Promise((resolve) => { emit = (value) => resolve({ value, done: false }) }), return: async () => ({ value: undefined, done: true }) } } }
  const { registerTelemetry } = await import("../src/telemetry.ts")
  const stop = await registerTelemetry({ session: { hook: async () => ({}) }, event: { subscribe: () => events } } as never,
    { baseURL: "http://127.0.0.1:1/v1", key: "k", routerURLs: [], routerProviders: ["local"] })
  try {
    const step = (type: string, data: object) => { emit?.({ id: `${type}-1`, type, created: 2, data: { sessionID: "s", assistantMessageID: "m", ...data } }) }
    await new Promise((r) => setTimeout(r, 0)); step("session.step.started", { model: { providerID: "local", id: "Senior" }, started: 1 })
    await new Promise((r) => setTimeout(r, 0)); step("session.step.ended", { tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } })
    await new Promise((r) => setTimeout(r, 1200))
    assert.equal(posts.length, 0)
  } finally { stop(); globalThis.fetch = original }
})
