import { createHash, timingSafeEqual } from "node:crypto";

const MAX_BATCH = 100;
const MAX_BYTES = 128 * 1024;
const RATE_PER_MINUTE = 60;
const rate = (globalThis.__trouterTelemetryRate ??= { minute: -1, count: 0 });

export class TelemetryRequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function authorizeTelemetry(request) {
  const key = process.env.TROUTER_TELEMETRY_KEY;
  const bearer = /^Bearer ([^\s,]+)$/i.exec(request.headers.get("authorization") || "")?.[1];
  if (!key || !bearer || !timingSafeEqual(hash(key), hash(bearer))) {
    throw new TelemetryRequestError("Unauthorized", 401);
  }
}

function hash(value) {
  return createHash("sha256").update(value).digest();
}

// ponytail: one budget for the dedicated key per server process. Use a shared
// limiter if the service starts running on multiple replicas.
function limitIngest(now) {
  const minute = Math.floor(now / 60000);
  if (rate.minute !== minute) Object.assign(rate, { minute, count: 0 });
  if (++rate.count > RATE_PER_MINUTE) throw new TelemetryRequestError("Too many requests", 429);
}

function invalid() {
  throw new TelemetryRequestError("Invalid telemetry batch", 400);
}

function fields(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !allowed.includes(key))) invalid();
}

function identifier(value, maxLength, pattern = /^[a-zA-Z0-9@][a-zA-Z0-9_./:@+%-]*$/) {
  if (typeof value !== "string" || value.length > maxLength || !pattern.test(value) || Object.hasOwn(Object.prototype, value)) invalid();
}

function integer(value, min = 0, max = 1e9) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid();
}

const MIN_EPOCH_MS = Date.UTC(2000, 0, 1);
const MAX_EPOCH_MS = Date.UTC(2100, 0, 1);
const EVENT_FIELDS = ["id", "at", "provider", "model", "accountId", "input", "output", "cached", "cacheWrite", "reasoning", "status", "durationMs", "quota", "limit"];

function validateEvent(event, now) {
  fields(event, EVENT_FIELDS);
  identifier(event.id, 192);
  identifier(event.provider, 128);
  identifier(event.model, 256, /^[a-zA-Z0-9@][a-zA-Z0-9_./:@+%-]*(?:\[1m\])?$/);
  if (event.accountId !== undefined) identifier(event.accountId, 256);
  integer(event.at, MIN_EPOCH_MS, now + 5 * 60000);
  if (!["ok", "error"].includes(event.status)) invalid();
  for (const key of ["input", "output", "cached", "cacheWrite", "reasoning"]) integer(event[key]);
  if (event.durationMs !== undefined) integer(event.durationMs);
  if (event.quota !== undefined) {
    if (!Array.isArray(event.quota) || event.quota.length > 12) invalid();
    const windows = new Set();
    for (const quota of event.quota) {
      fields(quota, ["window", "used", "resetAt"]);
      identifier(quota.window, 24);
      if (windows.has(quota.window) || !Number.isFinite(quota.used) || quota.used < 0 || quota.used > 1) invalid();
      windows.add(quota.window);
      integer(quota.resetAt, MIN_EPOCH_MS, MAX_EPOCH_MS);
    }
  }
  if (event.limit !== undefined) {
    fields(event.limit, ["kind", "resetAt"]);
    if (!["allowance", "burst"].includes(event.limit.kind)) invalid();
    if (event.limit.resetAt !== undefined) integer(event.limit.resetAt, MIN_EPOCH_MS, MAX_EPOCH_MS);
  }
}

export async function readTelemetryBatch(request, now = Date.now()) {
  authorizeTelemetry(request);
  limitIngest(now);
  const tooLarge = () => new TelemetryRequestError("Telemetry batch too large", 413);
  if (Number(request.headers.get("content-length")) > MAX_BYTES) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) invalid();
  const chunks = [];
  let size = 0;
  let body;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        void reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch (error) {
    if (error instanceof TelemetryRequestError) throw error;
    invalid();
  } finally {
    reader.releaseLock();
  }
  fields(body, ["events"]);
  if (!Array.isArray(body.events) || !body.events.length) invalid();
  if (body.events.length > MAX_BATCH) throw tooLarge();
  for (const event of body.events) validateEvent(event, now);
  return body.events;
}

export function telemetryErrorResponse(error) {
  if (error instanceof TelemetryRequestError) return Response.json({ error: error.message }, { status: error.status });
  console.error("[Telemetry] Request failed"); // Never log arbitrary client values.
  return Response.json({ error: "Telemetry request failed" }, { status: 500 });
}
