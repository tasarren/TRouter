// Claude request rules taken from upstream 85e9243f without its identity changes
// (User-Agent, beta flags, billing line). Two parts:
// - sanitizeClaudeRequestParams: drop parameter combinations Anthropic answers with HTTP 400.
// - classifyClaudeError: tell a shared-quota 429 (lock the account until the real reset)
//   from a request-scoped failure (do not rotate or lock a healthy account).
import { TRANSIENT_COOLDOWN_MS } from "../config/errorConfig.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";

const MAX_CLAUDE_RATE_LIMIT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000;

function headerValue(headers, name) {
  if (!headers) return "";
  if (typeof headers.get === "function") return headers.get(name) || "";
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
  return key ? headers[key] : "";
}

function isThinkingActive(body) {
  const type = body?.thinking?.type;
  return type === "enabled" || type === "adaptive";
}

function isForcedToolChoice(toolChoice) {
  return toolChoice === "any" || toolChoice?.type === "any" || toolChoice?.type === "tool";
}

function autoToolChoice(toolChoice) {
  const disableParallel = toolChoice?.disable_parallel_tool_use;
  return { type: "auto", ...(disableParallel !== undefined ? { disable_parallel_tool_use: disableParallel } : {}) };
}

/**
 * Drop the parameter combinations Anthropic answers with HTTP 400:
 * - forced tool_choice while thinking is on (models that cannot turn thinking
 *   off fall back to auto tool choice, the rest lose thinking for this turn)
 * - top_k: deprecated on current Claude models and never sent by Claude Code
 * - top_p below 0.95 while thinking is on, or next to temperature
 */
export function sanitizeClaudeRequestParams(body, provider) {
  if (!body || typeof body !== "object") return body;
  const caps = getCapabilitiesForModel(provider, body.model);
  let result = body;
  const edit = () => (result === body ? (result = { ...body }) : result);

  if (isForcedToolChoice(body.tool_choice) && (caps.forcedToolChoice === false || isThinkingActive(body))) {
    if (caps.forcedToolChoice === false || caps.thinkingCanDisable === false) {
      edit().tool_choice = autoToolChoice(body.tool_choice);
    } else {
      delete edit().thinking;
      if (body.output_config && typeof body.output_config === "object" && body.output_config.effort !== undefined) {
        const { effort, ...rest } = body.output_config;
        if (Object.keys(rest).length) result.output_config = rest;
        else delete result.output_config;
      }
    }
  }

  if (result.top_k !== undefined) delete edit().top_k;
  if (result.top_p !== undefined) {
    const lowTopP = typeof result.top_p !== "number" || result.top_p < 0.95;
    if ((isThinkingActive(result) && lowTopP) || result.temperature !== undefined) delete edit().top_p;
  }
  return result;
}

export function isUnifiedRateLimitRejection(headers) {
  const status = headerValue(headers, "anthropic-ratelimit-unified-status").trim().toLowerCase();
  const status5h = headerValue(headers, "anthropic-ratelimit-unified-5h-status").trim().toLowerCase();
  const status7d = headerValue(headers, "anthropic-ratelimit-unified-7d-status").trim().toLowerCase();
  if (status5h === "rejected" || status7d === "rejected") return true;
  if (status !== "rejected") return false;

  // An overage-only or Fable-only rejection does not describe the shared
  // subscription window. When both shared windows are explicitly allowed, the
  // credential is healthy for ordinary traffic and must not be cooled down.
  const status7dOI = headerValue(headers, "anthropic-ratelimit-unified-7d_oi-status").trim().toLowerCase();
  const overageStatus = headerValue(headers, "anthropic-ratelimit-unified-overage-status").trim().toLowerCase();
  const overageDisabledReason = headerValue(headers, "anthropic-ratelimit-unified-overage-disabled-reason").trim();
  const representativeClaim = headerValue(headers, "anthropic-ratelimit-unified-representative-claim").trim().toLowerCase();
  const overageRejected = status7dOI === "rejected" || overageStatus === "rejected" ||
    overageDisabledReason !== "" || representativeClaim.includes("overage");
  const sharedAllowed = (value) => value === "allowed" || value === "allowed_warning";
  if (overageRejected && sharedAllowed(status5h) && sharedAllowed(status7d)) return false;

  return true;
}

function parseResetValue(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) {
    const numeric = Number(value);
    // Small values are relative seconds; large values are Unix seconds.
    return numeric < 1_000_000_000 ? Date.now() + numeric * 1000 : numeric * 1000;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseClaudeResetMs(headers) {
  if (!isUnifiedRateLimitRejection(headers)) return null;
  const now = Date.now();
  const candidates = [];
  const add = (raw) => {
    const value = parseResetValue(raw);
    if (value && value > now) candidates.push(value);
  };

  add(headerValue(headers, "retry-after"));
  if (headerValue(headers, "anthropic-ratelimit-unified-5h-status").trim().toLowerCase() === "rejected") {
    add(headerValue(headers, "anthropic-ratelimit-unified-5h-reset"));
  }
  if (headerValue(headers, "anthropic-ratelimit-unified-7d-status").trim().toLowerCase() === "rejected") {
    add(headerValue(headers, "anthropic-ratelimit-unified-7d-reset"));
  }
  if (headerValue(headers, "anthropic-ratelimit-unified-7d_oi-status").trim().toLowerCase() === "rejected") {
    add(headerValue(headers, "anthropic-ratelimit-unified-7d_oi-reset"));
  }
  add(headerValue(headers, "anthropic-ratelimit-unified-reset"));

  if (candidates.length === 0) return null;
  return Math.min(Math.max(...candidates), now + MAX_CLAUDE_RATE_LIMIT_WINDOW_MS);
}

/**
 * Classify a Claude upstream failure so the account loop can tell a healthy
 * credential from a shared-quota rejection. Returns null when the error is not
 * Claude-specific and should follow the generic fallback rules.
 */
export function classifyClaudeError(status, errorText, headers) {
  const text = typeof errorText === "string" ? errorText : JSON.stringify(errorText || "");
  const lower = text.toLowerCase();

  if (status === 502 && /ECONNRESET|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|socket hang up|other side closed|did not send response headers/i.test(text)) {
    return { requestScoped: true, errorScope: "transport" };
  }
  if (status !== 429) return null;

  if (isUnifiedRateLimitRejection(headers)) {
    const resetsAtMs = parseClaudeResetMs(headers);
    return {
      requestScoped: false,
      resetsAtMs,
      cooldownMs: resetsAtMs ? Math.max(resetsAtMs - Date.now(), 1000) : TRANSIENT_COOLDOWN_MS,
      errorScope: "quota",
    };
  }

  const entitlement = lower.includes("fast request rejected") ||
    (lower.includes("fast") &&
      (lower.includes("usage credits") || lower.includes("credits are required")));
  return { requestScoped: true, errorScope: entitlement ? "entitlement" : "model" };
}
