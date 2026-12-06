// Live quota per account, read from upstream response headers (Claude, Codex) and,
// later, from usage APIs. In memory only: it is a cache of what the provider last said.
// Windows: { "5h": { used: 0..1, resetAt: ms }, "7d": {...} }.

const MAX_ENTRIES = 1000;
const snapshots = new Map(); // connectionId -> { provider, windows, at }

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function windowKey(minutes) {
  switch (minutes) {
    case 300: return "5h";
    case 10080: return "7d";
    default: return minutes > 0 ? `${minutes}m` : null;
  }
}

// Claude: anthropic-ratelimit-unified-<5h|7d|7d_oi>-utilization (0..1) and -reset (epoch s).
function parseClaude(headers) {
  const windows = {};
  for (const key of ["5h", "7d", "7d_oi"]) {
    const used = num(headers.get(`anthropic-ratelimit-unified-${key}-utilization`));
    const reset = num(headers.get(`anthropic-ratelimit-unified-${key}-reset`));
    if (used === null && reset === null) continue;
    windows[key] = { used: used ?? (headers.get(`anthropic-ratelimit-unified-${key}-status`) === "rejected" ? 1 : null), resetAt: reset ? reset * 1000 : null };
  }
  return windows;
}

// Codex: primary/secondary positions differ per plan (plus: primary=5h; prolite: primary=7d),
// so the window is named by its length (x-codex-*-window-minutes), never by position.
function parseCodex(headers) {
  const windows = {};
  for (const slot of ["primary", "secondary"]) {
    const key = windowKey(num(headers.get(`x-codex-${slot}-window-minutes`)));
    if (!key) continue;
    const used = num(headers.get(`x-codex-${slot}-used-percent`));
    const reset = num(headers.get(`x-codex-${slot}-reset-at`));
    windows[key] = { used: used === null ? null : used / 100, resetAt: reset ? reset * 1000 : null };
  }
  return windows;
}

const PARSERS = { claude: parseClaude, codex: parseCodex };

/** Record quota headers from an upstream response (success or error). Never throws. */
export function recordQuotaHeaders(provider, connectionId, headers) {
  try {
    const parse = PARSERS[provider];
    if (!parse || !connectionId || typeof headers?.get !== "function") return;
    const windows = parse(headers);
    if (!Object.keys(windows).length) return;
    if (snapshots.size >= MAX_ENTRIES && !snapshots.has(connectionId)) snapshots.delete(snapshots.keys().next().value);
    snapshots.set(connectionId, { provider, windows, at: Date.now() });
  } catch { /* fail-open: quota data is advisory */ }
}

/** Latest windows for an account, without windows whose reset already passed. */
export function getQuotaSnapshot(connectionId, now = Date.now()) {
  const snap = snapshots.get(connectionId);
  if (!snap) return null;
  const windows = Object.fromEntries(Object.entries(snap.windows).filter(([, w]) => !w.resetAt || w.resetAt > now));
  return Object.keys(windows).length ? { ...snap, windows } : null;
}

/** Compact header value: "5h=0.82@1796572800;7d=0.34@1797058800" (used fraction @ reset epoch s). */
export function formatQuotaHeader(connectionId) {
  const snap = getQuotaSnapshot(connectionId);
  if (!snap) return null;
  return Object.entries(snap.windows)
    .map(([k, w]) => `${k}=${w.used === null ? "" : Math.round(w.used * 100) / 100}@${w.resetAt ? Math.floor(w.resetAt / 1000) : ""}`)
    .join(";");
}

export function resetQuotaSnapshots() {
  snapshots.clear();
}
