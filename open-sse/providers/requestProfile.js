// Request profile: user-tunable upstream identity (headers, beta flags, body
// fingerprint) per provider and per account. One module owns the vocabulary,
// validation, layering and the request-time application, so the dashboard form,
// the API gate and the executor all read the same field list.
//
// Layers, last wins: registry built-ins → provider override
// (settings.providerOverrides[provider].profile) → account
// (providerSpecificData.requestProfile). An empty profile changes nothing, so
// a request without overrides is byte-identical to the registry behavior.

// Request-structure / auth headers a user override must never touch.
export const BLOCKED_HEADERS = new Set([
  "host", "content-length", "content-type", "connection", "transfer-encoding", "authorization", "cookie", "x-api-key",
]);
export const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
export const MAX_HEADERS = 30;
export const MAX_VALUE_LENGTH = 8192;

export const BETA_MODES = ["auto", "always", "never"];

// Known Anthropic beta flags with a one-line purpose. "auto" keeps 9router's own rule.
export const CLAUDE_BETA_FLAGS = [
  { flag: "claude-code-20250219", label: "Claude Code client" },
  { flag: "oauth-2025-04-20", label: "Subscription (OAuth) login" },
  { flag: "interleaved-thinking-2025-05-14", label: "Thinking between tool calls" },
  { flag: "context-management-2025-06-27", label: "Server-side context editing" },
  { flag: "thinking-token-count-2026-05-13", label: "Report thinking token counts" },
  { flag: "context-1m-2025-08-07", label: "1M context window" },
  { flag: "prompt-caching-scope-2026-01-05", label: "Prompt cache scope" },
  { flag: "token-efficient-tools-2026-03-28", label: "Compact tool encoding" },
  { flag: "redact-thinking-2026-02-12", label: "Signature-only thinking blocks" },
  { flag: "structured-outputs-2025-12-15", label: "Structured (JSON schema) output" },
  { flag: "fast-mode-2026-02-01", label: "Fast mode" },
  { flag: "advanced-tool-use-2025-11-20", label: "Tool search" },
  { flag: "effort-2025-11-24", label: "Reasoning effort" },
  { flag: "per-turn-control-2026-07-01", label: "Per-turn settings" },
  { flag: "mid-conversation-tool-changes-2026-07-01", label: "Tool list changes mid-conversation" },
  { flag: "extended-cache-ttl-2025-04-11", label: "1-hour prompt cache" },
  { flag: "thinking-display-updates-2026-08-18", label: "Streamed thinking updates" },
  { flag: "inline-tools-2026-09-15", label: "Inline tools (not seen from the real client)" },
  { flag: "advisor-tool-2026-03-01", label: "Advisor tool (not seen from the real client)" },
];

const BODY_SWITCHES = ["billingLine", "fakeUserId", "toolSuffix", "requestCleanup"];
export const CCH_MODES = ["random", "none"];
export const ENTRYPOINTS = ["sdk-cli", "cli", "sdk-ts", "claude-vscode"];

// Values the guided form shows; null means "keep the registry/built-in value".
export const EMPTY_PROFILE = Object.freeze({ headers: {}, betas: {}, betaExtra: "", body: {} });

/**
 * Presets from the 2026-12-05 capture of the real Claude Code client
 * (.orchestrator/plans/claude-fingerprint/PLAN.md, S4). "default" is the
 * empty profile: exactly what works today.
 */
export const CLAUDE_PRESETS = {
  default: { label: "9router default (works today)", profile: EMPTY_PROFILE },
  "cc-2.1.337-print": {
    label: "Claude Code 2.1.337, print mode (-p)",
    profile: {
      headers: {
        "User-Agent": "claude-cli/2.1.337 (external, sdk-cli)",
        "X-Stainless-Os": "Linux",
        "X-Stainless-Arch": "x64",
        "X-Stainless-Package-Version": "0.128.0",
        "X-Stainless-Runtime-Version": "v26.12.1",
        "X-Stainless-Helper-Method": "",
      },
      betas: {
        "prompt-caching-scope-2026-01-05": "never",
        "token-efficient-tools-2026-03-28": "never",
        "fast-mode-2026-02-01": "never",
        "redact-thinking-2026-02-12": "never",
        "structured-outputs-2025-12-15": "never",
        "extended-cache-ttl-2025-04-11": "always",
        "thinking-token-count-2026-05-13": "always",
      },
      betaExtra: "",
      body: { cch: "none", entrypoint: "sdk-cli" },
    },
  },
  "cc-2.1.337-interactive": {
    label: "Claude Code 2.1.337, interactive",
    profile: {
      headers: {
        "User-Agent": "claude-cli/2.1.337 (external, cli)",
        "X-Stainless-Os": "Linux",
        "X-Stainless-Arch": "x64",
        "X-Stainless-Package-Version": "0.128.0",
        "X-Stainless-Runtime-Version": "v26.12.1",
        "X-Stainless-Helper-Method": "",
      },
      betas: {
        "prompt-caching-scope-2026-01-05": "never",
        "token-efficient-tools-2026-03-28": "never",
        "fast-mode-2026-02-01": "never",
        "structured-outputs-2025-12-15": "never",
        "extended-cache-ttl-2025-04-11": "always",
        "thinking-token-count-2026-05-13": "always",
        "redact-thinking-2026-02-12": "always",
        "thinking-display-updates-2026-08-18": "always",
      },
      betaExtra: "",
      body: { cch: "none", entrypoint: "cli" },
    },
  },
};

/**
 * Validate an untrusted profile (API boundary). Returns { profile } or { error }.
 * Header values "" mean "remove this header"; absent means "keep built-in".
 */
export function normalizeProfile(input) {
  if (input == null) return { profile: null };
  if (typeof input !== "object" || Array.isArray(input)) return { error: "profile must be an object" };
  const out = { headers: {}, betas: {}, betaExtra: "", body: {} };

  const headers = input.headers ?? {};
  if (typeof headers !== "object" || Array.isArray(headers)) return { error: "profile.headers must be an object" };
  const entries = Object.entries(headers);
  if (entries.length > MAX_HEADERS) return { error: `Too many headers (max ${MAX_HEADERS})` };
  for (const [name, value] of entries) {
    if (!HEADER_NAME_RE.test(name)) return { error: `Invalid header name: ${name}` };
    if (BLOCKED_HEADERS.has(name.toLowerCase())) return { error: `Header ${name} cannot be overridden` };
    if (typeof value !== "string" || /[\r\n]/.test(value)) return { error: `Invalid value for header ${name}` };
    if (value.length > MAX_VALUE_LENGTH) return { error: `Header ${name} value too long` };
    out.headers[name] = value;
  }

  const betas = input.betas ?? {};
  if (typeof betas !== "object" || Array.isArray(betas)) return { error: "profile.betas must be an object" };
  for (const [flag, mode] of Object.entries(betas)) {
    if (!/^[a-z0-9-]{3,80}$/.test(flag)) return { error: `Invalid beta flag: ${flag}` };
    if (!BETA_MODES.includes(mode)) return { error: `Invalid mode for ${flag}: ${mode}` };
    if (mode !== "auto") out.betas[flag] = mode;
  }

  const extra = input.betaExtra ?? "";
  if (typeof extra !== "string" || extra.length > 1000 || !/^[a-z0-9,\s-]*$/.test(extra)) {
    return { error: "profile.betaExtra must be a comma-separated list of flags" };
  }
  out.betaExtra = splitFlags(extra).join(",");

  const body = input.body ?? {};
  if (typeof body !== "object" || Array.isArray(body)) return { error: "profile.body must be an object" };
  for (const key of BODY_SWITCHES) {
    if (body[key] === undefined || body[key] === null) continue;
    if (typeof body[key] !== "boolean") return { error: `profile.body.${key} must be true or false` };
    out.body[key] = body[key];
  }
  if (body.cch != null) {
    if (!CCH_MODES.includes(body.cch)) return { error: `profile.body.cch must be one of ${CCH_MODES.join(", ")}` };
    out.body.cch = body.cch;
  }
  if (body.entrypoint != null) {
    if (!ENTRYPOINTS.includes(body.entrypoint)) return { error: `profile.body.entrypoint must be one of ${ENTRYPOINTS.join(", ")}` };
    out.body.entrypoint = body.entrypoint;
  }

  const empty = !Object.keys(out.headers).length && !Object.keys(out.betas).length && !out.betaExtra && !Object.keys(out.body).length;
  return { profile: empty ? null : out };
}

/** Merge profiles; later ones win field by field. Null/undefined layers are skipped. */
export function mergeProfiles(...layers) {
  const out = { headers: {}, betas: {}, betaExtra: "", body: {} };
  for (const layer of layers) {
    if (!layer) continue;
    Object.assign(out.headers, layer.headers);
    Object.assign(out.betas, layer.betas);
    if (layer.betaExtra) out.betaExtra = layer.betaExtra;
    Object.assign(out.body, layer.body);
  }
  return out;
}

export function isEmptyProfile(profile) {
  return !profile || (!Object.keys(profile.headers || {}).length && !Object.keys(profile.betas || {}).length
    && !profile.betaExtra && !Object.keys(profile.body || {}).length);
}

function splitFlags(value) {
  return String(value || "").split(",").map((f) => f.trim()).filter(Boolean);
}

/**
 * Apply the profile to the final upstream headers (mutates).
 * - Beta flags: "always" adds, "never" removes, extra flags are appended.
 * - Header values replace built-ins; "" removes the header.
 * Header names match case-insensitively so a lowercase built-in is replaced, not duplicated.
 */
export function applyProfileHeaders(headers, profile) {
  if (!headers || isEmptyProfile(profile)) return headers;
  const betaKey = Object.keys(headers).find((k) => k.toLowerCase() === "anthropic-beta");
  const hasBetaChange = Object.keys(profile.betas || {}).length || profile.betaExtra;
  if (hasBetaChange) {
    const flags = splitFlags(betaKey ? headers[betaKey] : "");
    for (const [flag, mode] of Object.entries(profile.betas || {})) {
      const index = flags.indexOf(flag);
      if (mode === "never" && index >= 0) flags.splice(index, 1);
      if (mode === "always" && index < 0) flags.push(flag);
    }
    for (const flag of splitFlags(profile.betaExtra)) if (!flags.includes(flag)) flags.push(flag);
    const key = betaKey || "Anthropic-Beta";
    if (flags.length) headers[key] = flags.join(",");
    else delete headers[key];
  }
  for (const [name, value] of Object.entries(profile.headers || {})) {
    for (const existing of Object.keys(headers)) {
      if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing];
    }
    if (value !== "") headers[name] = value;
  }
  return headers;
}

/** Body option with its default; the default keeps today's behavior. */
export function profileBodyOption(profile, key) {
  const value = profile?.body?.[key];
  const defaults = { billingLine: true, fakeUserId: true, toolSuffix: true, requestCleanup: true, cch: "random", entrypoint: "sdk-cli" };
  return value === undefined ? defaults[key] : value;
}

/** Effective profile for a request: provider override, then the account's own. */
export function resolveRequestProfile(providerOverride, credentials) {
  return mergeProfiles(providerOverride?.profile, credentials?.providerSpecificData?.requestProfile);
}
