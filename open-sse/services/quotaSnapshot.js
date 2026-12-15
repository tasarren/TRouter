// Live quota per account, read from upstream response headers (Claude, Codex) and,
// later, from usage APIs. In memory only: it is a cache of what the provider last said.
// Windows: { "5h": { used: 0..1, resetAt: ms }, "7d": {...} }.

const MAX_ENTRIES = 1000;
// On globalThis: Next.js bundles route handlers separately, so a module-level Map would
// split between the chat route (headers) and the usage route (polls) in one process.
const shared = (globalThis.__trouterQuota ??= { snapshots: new Map(), ownResets: new Map(), resetListeners: new Set() });
const snapshots = shared.snapshots; // connectionId -> { provider, windows, at }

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

// Usage-API quota rows (dashboard tracker shape: used 0..100, resetAt ISO) -> window key.
// Codex names rows by slot, so its key comes from windowSeconds (prolite: "session" is 7d).
function usageWindowKey(provider, name, quota) {
  if (provider === "codex") {
    if (name !== "session" && name !== "weekly") return null;
    return quota.windowSeconds ? windowKey(quota.windowSeconds / 60) : name === "session" ? "5h" : "7d";
  }
  switch (`${provider}:${name}`) {
    case "claude:session (5h)": case "opencode-go:Rolling": return "5h";
    case "claude:weekly (7d)": case "opencode-go:Weekly": return "7d";
    case "opencode-go:Monthly": return "30d";
    default: return null;
  }
}

// ── early-reset detection ───────────────────────────────────────────
// A window reset early when its usage falls to RESET_TO_MAX or less at least RESET_EARLY_MS
// before its stored reset time. Small drops (rounding, header vs usage-API differences, the
// last minutes of a window) are not resets. Resets TRouter spent itself (markOwnReset)
// within OWN_RESET_MS are reported as own.
export const RESET_TO_MAX = 0.05;
export const RESET_EARLY_MS = 30 * 60 * 1000;
const RESET_MIN_FROM = 0.1;
const OWN_RESET_MS = 10 * 60 * 1000;
const { ownResets, resetListeners } = shared; // connectionId -> ms of our last spend; listeners

/** Subscribe to early resets: fn({ provider, connectionId, window, from, to, resetAt, own }). */
export function onEarlyReset(fn) {
  resetListeners.add(fn);
  return () => resetListeners.delete(fn);
}

/** Call right after TRouter spends a reset grant/credit for this account. */
export function markOwnReset(connectionId, now = Date.now()) {
  ownResets.set(connectionId, now);
}

function detectEarlyResets(provider, connectionId, prevWindows, windows, now) {
  if (!prevWindows || !resetListeners.size) return;
  for (const [key, w] of Object.entries(windows)) {
    const old = prevWindows[key];
    if (old?.used == null || w.used == null || !old.resetAt) continue;
    if (w.used > RESET_TO_MAX || old.used < RESET_MIN_FROM || now > old.resetAt - RESET_EARLY_MS) continue;
    const own = now - (ownResets.get(connectionId) || 0) < OWN_RESET_MS;
    const event = { provider, connectionId, window: key, from: old.used, to: w.used, resetAt: old.resetAt, own, at: now };
    for (const fn of resetListeners) {
      try { fn(event); } catch { /* listener errors must not break quota tracking */ }
    }
  }
}

function store(provider, connectionId, windows) {
  if (!Object.keys(windows).length) return;
  const prev = snapshots.get(connectionId);
  detectEarlyResets(provider, connectionId, prev?.windows, windows, Date.now());
  if (snapshots.size >= MAX_ENTRIES && !prev) snapshots.delete(snapshots.keys().next().value);
  snapshots.set(connectionId, { provider, windows: { ...prev?.windows, ...windows }, at: Date.now() });
}

// ── auto-use resets: fill accounts whose reset grant expires soon ─────
const FILL_MS = 24 * 3600 * 1000;
const fill = (shared.resetFill ??= new Map()); // connectionId -> grant expiry ms

/** Set (or clear with null) the soonest auto-usable grant expiry for an account. */
export function setResetFill(connectionId, expiresAt) {
  if (expiresAt) fill.set(connectionId, expiresAt);
  else fill.delete(connectionId);
}

/** reset-first prefers this account: its grant expires within 24 h, so fill it first. */
export function wantsResetFill(connectionId, now = Date.now()) {
  const exp = fill.get(connectionId);
  return Boolean(exp && exp > now && exp - now <= FILL_MS);
}

/** Startup seed from stored history; never overwrites live data and never fires events. */
export function seedQuotaSnapshot(provider, connectionId, windows, at) {
  if (!connectionId || snapshots.has(connectionId) || !Object.keys(windows || {}).length) return;
  snapshots.set(connectionId, { provider, windows, at });
}

// ── quota spikes ────────────────────────────────────────────────────
// Between two responses on one account (headers only, so usage polls never span long gaps),
// a window that rises SPIKE_POINTS or more is a spike: usually a cold cache after a switch.
export const SPIKE_POINTS = 0.03;
const SPIKE_GAP_MS = 15 * 60 * 1000;
const lastHeaders = (shared.lastHeaders ??= new Map()); // connectionId -> { windows, at }
const spikeListeners = (shared.spikeListeners ??= new Set());

/** Subscribe to spikes: fn({ provider, connectionId, window, from, to, since, at }). */
export function onQuotaSpike(fn) {
  spikeListeners.add(fn);
  return () => spikeListeners.delete(fn);
}

function detectSpikes(provider, connectionId, windows, now) {
  const prev = lastHeaders.get(connectionId);
  lastHeaders.set(connectionId, { windows, at: now });
  if (!prev || now - prev.at > SPIKE_GAP_MS || !spikeListeners.size) return;
  for (const [key, w] of Object.entries(windows)) {
    const old = prev.windows[key];
    if (old?.used == null || w.used == null || old.resetAt !== w.resetAt && Math.abs((old.resetAt || 0) - (w.resetAt || 0)) >= 60_000) continue;
    if (w.used - old.used < SPIKE_POINTS - 1e-9) continue;
    const event = { provider, connectionId, window: key, from: old.used, to: w.used, since: prev.at, at: now };
    for (const fn of spikeListeners) {
      try { fn(event); } catch { /* listener errors must not break quota tracking */ }
    }
  }
}

/** Record quota headers from an upstream response (success or error). Never throws. */
export function recordQuotaHeaders(provider, connectionId, headers) {
  try {
    const parse = PARSERS[provider];
    if (!parse || !connectionId || typeof headers?.get !== "function") return;
    const windows = parse(headers);
    if (!Object.keys(windows).length) return;
    store(provider, connectionId, windows);
    detectSpikes(provider, connectionId, windows, Date.now());
  } catch { /* fail-open: quota data is advisory */ }
}

/** Record a usage-API result ({ quotas: { name: { used 0..100, resetAt } } }). Never throws. */
export function recordQuotaUsage(provider, connectionId, usage) {
  try {
    if (!connectionId || !usage?.quotas) return;
    const windows = {};
    for (const [name, q] of Object.entries(usage.quotas)) {
      const key = usageWindowKey(provider, name, q);
      const used = Number(q?.used);
      if (!key || !Number.isFinite(used)) continue;
      const resetAt = q.resetAt ? Date.parse(q.resetAt) : NaN;
      windows[key] = { used: Math.min(1, Math.max(0, used / 100)), resetAt: Number.isFinite(resetAt) ? resetAt : null };
    }
    store(provider, connectionId, windows);
  } catch { /* fail-open */ }
}

// ── reset-first ranking ─────────────────────────────────────────────
// Waste score = remaining fraction of the longest window / hours until it resets: quota that
// resets soon and is still unused would be lost, so that account goes first.
const EXHAUSTED = 0.99;
const STALE_MS = 30 * 60 * 1000;
const HYSTERESIS = 1.25;
const WINDOW_ORDER = ["30d", "7d", "5h"];

/** { exhausted, score|null, label } for one account; score null = no fresh data. */
export function quotaScore(connectionId, now = Date.now()) {
  const snap = getQuotaSnapshot(connectionId, now);
  if (!snap || now - snap.at > STALE_MS) return { exhausted: false, score: null, label: "no data" };
  const exhausted = Object.values(snap.windows).some((w) => w.used !== null && w.used >= EXHAUSTED);
  const key = WINDOW_ORDER.find((k) => snap.windows[k]?.used !== null && snap.windows[k]?.used !== undefined && snap.windows[k]?.resetAt)
    || Object.keys(snap.windows).find((k) => snap.windows[k].used !== null && snap.windows[k].resetAt);
  if (!key) return { exhausted, score: null, label: "no reset" };
  const w = snap.windows[key];
  const hours = Math.max(1, (w.resetAt - now) / 3_600_000);
  const left = 1 - w.used;
  return {
    exhausted,
    score: exhausted ? 0 : left / hours,
    label: `${key} ${Math.round(left * 100)}% left @${hours >= 48 ? `${(hours / 24).toFixed(1)}d` : `${Math.round(hours)}h`}`,
  };
}

/**
 * Pick an account for reset-first. Skips exhausted accounts (unless all are), keeps
 * `currentId` unless another scores HYSTERESIS times higher (keeps the prompt cache warm),
 * and puts accounts without data after known ones, in their given (priority) order.
 */
export function pickResetFirst(connections, currentId = null, now = Date.now()) {
  const ranked = connections.map((c, i) => ({ c, i, ...quotaScore(c.id, now) }));
  const usable = ranked.filter((r) => !r.exhausted);
  const pool = usable.length ? usable : ranked;
  pool.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.i - b.i);
  const best = pool[0];
  const current = pool.find((r) => r.c.id === currentId);
  if (!current || current === best) return best;
  if (best.score === null) return current; // nobody has data: stay
  if (current.score === null) return best; // known beats unknown
  return best.score >= current.score * HYSTERESIS ? best : current;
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
  lastHeaders.clear();
}
