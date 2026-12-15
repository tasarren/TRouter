// Time range + formatting helpers shared by the usage page, its charts and the analytics view.
// A range is { preset } for a named period or { preset: "custom", from, to } in epoch ms.

export const RANGE_PRESETS = [
  { value: "today", label: "Today" },
  { value: "24h", label: "24h" },
  { value: "48h", label: "48h" },
  { value: "72h", label: "72h" },
  { value: "7d", label: "7d" },
  { value: "14d", label: "14d" },
  { value: "30d", label: "30d" },
  { value: "all", label: "All" },
];

export const DEFAULT_RANGE = { preset: "today" };

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Query params for /api/usage/stats and /api/usage/series.
export function rangeParams(range, extra = {}) {
  const qs = new URLSearchParams();
  if (range.preset === "custom") {
    qs.set("from", String(range.from));
    qs.set("to", String(range.to));
  } else {
    qs.set("period", range.preset);
  }
  for (const [k, v] of Object.entries(extra)) if (v) qs.set(k, String(v));
  return qs;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function rangeLabel(range) {
  if (range.preset !== "custom") return RANGE_PRESETS.find((p) => p.value === range.preset)?.label || range.preset;
  return `${dateTimeFmt.format(range.from)} – ${dateTimeFmt.format(range.to)}`;
}

// Axis label for a bucket start, precise enough for the bucket size.
export function bucketLabel(t, bucketMs) {
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (bucketMs < MINUTE) return `${hm}:${pad(d.getSeconds())}`;
  if (bucketMs < DAY) return bucketMs < HOUR && d.getHours() === 0 && d.getMinutes() === 0 ? dateFmt.format(d) : hm;
  return dateFmt.format(d);
}

export function bucketTitle(t, bucketMs) {
  const end = new Date(t + bucketMs);
  const opts = bucketMs < MINUTE
    ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }
    : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };
  const f = new Intl.DateTimeFormat(undefined, opts);
  return bucketMs >= DAY ? dateFmt.format(t) : `${f.format(t)} – ${f.format(end)}`;
}

export function fmtBucket(ms) {
  if (ms < MINUTE) return `${ms / SECOND}s`;
  if (ms < HOUR) return `${ms / MINUTE}m`;
  if (ms < DAY) return `${ms / HOUR}h`;
  return `${ms / DAY}d`;
}

export function fmtDuration(ms) {
  if (ms == null) return "—";
  if (ms < SECOND) return `${Math.round(ms)}ms`;
  if (ms < MINUTE) return `${(ms / SECOND).toFixed(ms < 10 * SECOND ? 2 : 1)}s`;
  return `${(ms / MINUTE).toFixed(1)}m`;
}

// 1.2K / 3.4M / 1.0B: compact so chart axes never overflow.
const compactFmt = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
export const fmtTokens = (n) => compactFmt.format(n || 0);

export const fmtPct = (n) => (n == null || !Number.isFinite(n) ? "—" : `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`);
export const fmtCost = (n) => `$${(n || 0) < 1 ? (n || 0).toFixed(4) : (n || 0).toFixed(2)}`;

// Cache-read share of input. Input already includes cache read and write.
export const cacheHitRate = (m) => (m.input > 0 ? m.cached / m.input : null);
// Input that neither came from nor went into the cache.
export const uncachedInput = (m) => Math.max(0, (m.input || 0) - (m.cached || 0) - (m.cacheWrite || 0));
