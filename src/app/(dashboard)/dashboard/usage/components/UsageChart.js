"use client";

import { useState, useEffect, useMemo } from "react";
import PropTypes from "prop-types";
import {
  ComposedChart,
  Area,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
} from "recharts";
import { fmtTokens, rangeParams, bucketLabel, bucketTitle, fmtBucket, fmtCost, fmtPct, fmtDuration, cacheHitRate, uncachedInput } from "./usageRange";

const fmtCount = (n) => fmtTokens(n || 0);

export const COLORS = {
  uncached: "#6366f1",
  cached: "#22c55e",
  cacheWrite: "#f59e0b",
  output: "#ec4899",
  reasoning: "#a855f7",
  ok: "#14b8a6",
  errors: "#ef4444",
  cost: "#f59e0b",
  hit: "#22c55e",
  p50: "#3b82f6",
  p95: "#f59e0b",
  p99: "#ef4444",
  ttft: "#14b8a6",
};

const MAX_SERIES = 8;
const OTHER = "__other";
const SERIES_COLORS = ["#6366f1", "#14b8a6", "#f59e0b", "#ec4899", "#22c55e", "#3b82f6", "#ef4444", "#a855f7"];
const OTHER_COLOR = "#9ca3af";

// One entry per chart view: which series to draw and how to read them from a bucket.
export const CHART_VIEWS = {
  tokens: {
    label: "Tokens by type", type: "area", stacked: true, formatter: fmtTokens,
    series: [
      { key: "uncached", label: "Input (uncached)", color: COLORS.uncached, value: uncachedInput },
      { key: "cached", label: "Cache read", color: COLORS.cached, value: (b) => b.cached },
      { key: "cacheWrite", label: "Cache write", color: COLORS.cacheWrite, value: (b) => b.cacheWrite },
      { key: "output", label: "Output", color: COLORS.output, value: (b) => b.output },
    ],
  },
  requests: {
    label: "Requests", type: "bar", stacked: true, formatter: fmtCount,
    series: [
      { key: "ok", label: "Succeeded", color: COLORS.ok, value: (b) => b.requests - b.errors },
      { key: "errors", label: "Failed", color: COLORS.errors, value: (b) => b.errors },
    ],
  },
  cache: {
    label: "Cache hit %", type: "line", formatter: fmtPct, domain: [0, 1],
    series: [{ key: "hit", label: "Cache read / input", color: COLORS.hit, value: cacheHitRate }],
  },
  cost: {
    label: "Cost", type: "area", formatter: fmtCost,
    series: [{ key: "cost", label: "Cost", color: COLORS.cost, value: (b) => b.cost }],
  },
  latency: {
    label: "Latency", type: "line", formatter: fmtDuration,
    series: [
      { key: "p50", label: "p50", color: COLORS.p50, value: (b) => b.p50 },
      { key: "p95", label: "p95", color: COLORS.p95, value: (b) => b.p95 },
      { key: "p99", label: "p99", color: COLORS.p99, value: (b) => b.p99 },
      { key: "ttft", label: "TTFT p95", color: COLORS.ttft, value: (b) => b.ttftP95, dashed: true },
    ],
  },
};

// Per-group bands (top MAX_SERIES by metric, rest in "Other") built from bucket.groups.
// Keys are indexes (g0..) because model names contain dots, which Recharts reads as paths.
export function groupView(data, metric, labelOf = (k) => k) {
  const totals = {};
  for (const b of data.buckets) {
    for (const [k, g] of Object.entries(b.groups || {})) totals[k] = (totals[k] || 0) + (g[metric] || 0);
  }
  const ranked = Object.keys(totals).filter((k) => totals[k] > 0).sort((a, b) => totals[b] - totals[a]);
  const top = ranked.slice(0, MAX_SERIES);
  const rest = new Set(ranked.slice(MAX_SERIES));
  const series = top.map((k, i) => ({
    key: `g${i}`, label: labelOf(k), title: k, color: SERIES_COLORS[i], value: (b) => b.groups?.[k]?.[metric] || 0,
  }));
  if (rest.size) {
    series.push({
      key: OTHER, label: `Other (${rest.size})`, title: [...rest].join("\n"), color: OTHER_COLOR,
      value: (b) => Object.entries(b.groups || {}).reduce((s, [k, g]) => s + (rest.has(k) ? g[metric] || 0 : 0), 0),
    });
  }
  const formatter = metric === "cost" ? fmtCost : fmtTokens;
  return { label: "By group", type: "area", stacked: true, formatter, series };
}

// Quota level per account × window (step lines, 0..1). keys from data.quotaKeys.
export function quotaLevelView(data, labelOf, keys = data.quotaKeys || []) {
  return {
    label: "Quota used", type: "line", step: true, connectNulls: true, formatter: fmtPct, domain: [0, 1],
    series: keys.map((k, i) => ({ key: `q${i}`, label: labelOf(k), title: k, color: SERIES_COLORS[i % SERIES_COLORS.length], value: (b) => b.quota?.levels?.[k] ?? null })),
  };
}

// Total tokens spent per 1% of quota, one line per account × window (keys follow the page
// filters). A point exists only in buckets where that quota stepped up; lines bridge the gaps.
export function tokensPerPctView(data, labelOf, keys = data.quotaKeys || []) {
  const avg = {};
  for (const k of keys) {
    let rise = 0;
    let tokens = 0;
    for (const b of data.buckets) {
      rise += b.quota?.rise?.[k] || 0;
      const t = b.quota?.stepTokens?.[k];
      if (t) tokens += t.uncached + t.cached + t.cacheWrite + t.output;
    }
    avg[k] = rise ? tokens / (rise * 100) : null;
  }
  const shown = keys.filter((k) => avg[k] != null);
  return {
    label: "Tokens per 1% quota", type: "line", curve: "linear", connectNulls: true, formatter: fmtTokens,
    series: shown.map((k) => ({
      key: `q${keys.indexOf(k)}`,
      label: `${labelOf(k)} · avg ${fmtTokens(avg[k])}`,
      title: "Total tokens (input incl. cache + output) per 1% of this window",
      color: SERIES_COLORS[keys.indexOf(k) % SERIES_COLORS.length],
      value: (b) => {
        const rise = b.quota?.rise?.[k];
        const t = b.quota?.stepTokens?.[k];
        return rise && t ? (t.uncached + t.cached + t.cacheWrite + t.output) / (rise * 100) : null;
      },
    })),
  };
}

export const modelLabel = (key, showProvider = true) => {
  const [model, provider] = key.split("|");
  return showProvider && provider ? `${model} (${provider})` : model;
};

const TOOLTIP_STYLE = {
  backgroundColor: "var(--color-bg)",
  border: "1px solid var(--color-border)",
  borderRadius: "8px",
  fontSize: "12px",
};

function SeriesTooltip({ active, payload, series, formatter, bucketMs, stacked }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const items = series.filter((s) => row[s.key] != null && (row[s.key] > 0 || !stacked));
  const total = series.reduce((sum, s) => sum + (row[s.key] || 0), 0);
  return (
    <div style={TOOLTIP_STYLE} className="max-w-[320px] px-3 py-2">
      <div className="mb-1 font-medium">{bucketTitle(row.t, bucketMs)}</div>
      {items.map((s) => (
        <div key={s.key} className="flex items-center justify-between gap-4">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
            <span className="truncate">{s.label}</span>
          </span>
          <span className="font-mono">{formatter(row[s.key])}</span>
        </div>
      ))}
      {stacked && items.length > 1 && (
        <div className="mt-1 flex justify-between gap-4 border-t border-border pt-1 font-medium">
          <span>Total</span>
          <span className="font-mono">{formatter(total)}</span>
        </div>
      )}
    </div>
  );
}

/**
 * One time-series chart over `data.buckets`. `view` picks the series (CHART_VIEWS entry or groupView()).
 * Legend chips hide series. When `onZoom(from, to)` is set, dragging across the plot selects a range.
 */
export function SeriesChart({ data, view, height = 220, syncId, onZoom, markers = [] }) {
  const [hidden, setHidden] = useState(() => new Set());
  const [drag, setDrag] = useState(null);
  const bucketMs = data.bucketMs;
  const rows = useMemo(() => data.buckets.map((b) => {
    const row = { t: b.t };
    for (const s of view.series) row[s.key] = s.value(b) ?? null;
    return row;
  }), [data, view]);
  const visible = view.series.filter((s) => !hidden.has(s.key));
  const hasData = rows.some((r) => view.series.some((s) => (r[s.key] || 0) > 0));

  const toggle = (key) => setHidden((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  const zoomHandlers = onZoom ? {
    onMouseDown: (e) => e?.activeLabel != null && setDrag({ a: e.activeLabel, b: e.activeLabel }),
    onMouseMove: (e) => drag && e?.activeLabel != null && setDrag((d) => ({ ...d, b: e.activeLabel })),
    onMouseUp: () => {
      if (drag && drag.a !== drag.b) {
        const lo = Math.min(drag.a, drag.b);
        const hi = Math.max(drag.a, drag.b) + bucketMs;
        onZoom(lo, Math.min(hi, data.to));
      }
      setDrag(null);
    },
    onMouseLeave: () => setDrag(null),
  } : {};

  if (!hasData) {
    return <div className="flex items-center justify-center text-sm text-text-muted" style={{ height }}>No data for this range</div>;
  }

  const axisTick = { fontSize: 10, fill: "currentColor", fillOpacity: 0.5 };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className={onZoom ? "cursor-crosshair select-none" : undefined}>
        <ResponsiveContainer width="100%" height={height}>
          <ComposedChart data={rows} syncId={syncId} margin={{ top: 4, right: 8, left: 0, bottom: 0 }} {...zoomHandlers}>
            <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.1} />
            <XAxis dataKey="t" tick={axisTick} tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(t) => bucketLabel(t, bucketMs)} />
            <YAxis tick={axisTick} tickLine={false} axisLine={false} tickFormatter={view.formatter} width={56} domain={view.domain || [0, "auto"]} allowDecimals={view.domain ? true : undefined} />
            <Tooltip content={<SeriesTooltip series={visible} formatter={view.formatter} bucketMs={bucketMs} stacked={view.stacked} />} />
            {visible.map((s) => {
              const common = { dataKey: s.key, name: s.label, isAnimationActive: false };
              if (view.type === "bar") return <Bar key={s.key} {...common} stackId={view.stacked ? "s" : undefined} fill={s.color} maxBarSize={24} />;
              if (view.type === "line") return <Line key={s.key} {...common} type={view.step ? "stepAfter" : view.curve || "monotone"} connectNulls={!!view.connectNulls} stroke={s.color} strokeWidth={1.5} strokeDasharray={s.dashed ? "4 3" : undefined} dot={false} />;
              return <Area key={s.key} {...common} type="monotone" stackId={view.stacked ? "s" : undefined} stroke={s.color} strokeWidth={1.5} fill={s.color} fillOpacity={0.25} dot={false} activeDot={{ r: 3 }} />;
            })}
            {markers.map((m) => (
              <ReferenceLine key={`${m.t}-${m.label}`} x={data.from + Math.floor((m.t - data.from) / bucketMs) * bucketMs} stroke={m.color || "#f97316"} strokeDasharray="3 3" label={{ value: "⟲", position: "top", fill: m.color || "#f97316", fontSize: 12 }} />
            ))}
            {drag && drag.a !== drag.b && <ReferenceArea x1={drag.a} x2={drag.b} strokeOpacity={0.3} fill="var(--color-primary, #6366f1)" fillOpacity={0.15} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {view.series.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Series shown in chart">
          {view.series.map((s) => {
            const shown = !hidden.has(s.key);
            return (
              <button
                key={s.key}
                type="button"
                aria-pressed={shown}
                title={s.title || s.label}
                onClick={() => toggle(s.key)}
                className={`flex max-w-[240px] items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs transition-opacity ${shown ? "text-text" : "text-text-muted line-through opacity-50"}`}
              >
                <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
                <span className="truncate">{s.label}</span>
              </button>
            );
          })}
          {hidden.size > 0 && (
            <button type="button" onClick={() => setHidden(new Set())} className="px-1 text-xs text-primary hover:underline">
              Reset
            </button>
          )}
        </div>
      )}
    </div>
  );
}

SeriesChart.propTypes = {
  data: PropTypes.shape({ buckets: PropTypes.array.isRequired, bucketMs: PropTypes.number.isRequired, to: PropTypes.number }).isRequired,
  view: PropTypes.shape({ series: PropTypes.array.isRequired, formatter: PropTypes.func.isRequired, type: PropTypes.string }).isRequired,
  height: PropTypes.number,
  syncId: PropTypes.string,
  onZoom: PropTypes.func,
  markers: PropTypes.arrayOf(PropTypes.shape({ t: PropTypes.number.isRequired, label: PropTypes.string, color: PropTypes.string })),
};

// Fetch a /api/usage/series URL. Keeps the last data while a new URL loads.
export function useSeries(url) {
  const [result, setResult] = useState({ url: null, data: null, error: "" });
  useEffect(() => {
    let cancelled = false;
    fetch(url)
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error((await r.json().catch(() => null))?.error || r.statusText))))
      .then((data) => { if (!cancelled) setResult({ url, data, error: "" }); })
      .catch((e) => { if (!cancelled) setResult((prev) => ({ url, data: prev.data, error: e.message || "Request failed" })); });
    return () => { cancelled = true; };
  }, [url]);
  return { data: result.data, error: result.error, loading: result.url !== url };
}
