"use client";

import { useEffect, useMemo, useState } from "react";
import PropTypes from "prop-types";
import Card from "@/shared/components/Card";
import { fmtTokens } from "./UsageTable";
import { SeriesChart, CHART_VIEWS, groupView, modelLabel, useSeries, quotaLevelView, tokensPerPctView } from "./UsageChart";
import RequestDetailsTab from "./RequestDetailsTab";
import RequestsTable from "./RequestsTable";
import { rangeParams, rangeLabel, fmtBucket, fmtCost, fmtPct, fmtDuration, cacheHitRate } from "./usageRange";

const GRANULARITY = [
  { value: "", label: "Auto" },
  { value: "1000", label: "1s" },
  { value: "10000", label: "10s" },
  { value: "60000", label: "1m" },
  { value: "300000", label: "5m" },
  { value: "900000", label: "15m" },
  { value: "3600000", label: "1h" },
  { value: "86400000", label: "1d" },
];

const GROUPS = [
  { value: "model", label: "Model" },
  { value: "provider", label: "Provider" },
  { value: "account", label: "Account" },
  { value: "endpoint", label: "Endpoint" },
  { value: "status", label: "Status" },
  { value: "inputBand", label: "Input size" },
];

const WINDOW_ORDER = ["5h", "7d", "7d_oi"];
const sumTokens = (t) => (t ? t.uncached + t.cached + t.cacheWrite + t.output : 0);

const BREAKDOWN_COLUMNS = [
  { key: "requests", label: "Requests", fmt: fmtTokens },
  { key: "errors", label: "Failed", fmt: fmtTokens },
  { key: "errorRate", label: "Fail %", fmt: fmtPct },
  { key: "input", label: "Input", fmt: fmtTokens },
  { key: "cached", label: "Cache read", fmt: fmtTokens },
  { key: "hitRate", label: "Hit %", fmt: fmtPct },
  { key: "cacheWrite", label: "Cache write", fmt: fmtTokens },
  { key: "output", label: "Output", fmt: fmtTokens },
  { key: "cost", label: "Cost", fmt: fmtCost },
  { key: "quota7d", label: "Quota 7d", fmt: (n) => (n ? `${(n * 100).toFixed(0)} pt` : "—"), accountOnly: true },
  { key: "quota5h", label: "Quota 5h", fmt: (n) => (n ? `${(n * 100).toFixed(0)} pt` : "—"), accountOnly: true },
  { key: "p50", label: "p50", fmt: fmtDuration },
  { key: "p95", label: "p95", fmt: fmtDuration },
  { key: "p99", label: "p99", fmt: fmtDuration },
  { key: "ttftP95", label: "TTFT p95", fmt: fmtDuration },
];

const selectClass = "h-8 rounded-md border border-border bg-surface px-2 text-xs text-text-main focus:outline-none focus:ring-2 focus:ring-primary/40";

function Kpi({ label, value, sub, tone }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-[10px] border border-border-subtle bg-surface px-3 py-2">
      <span className="truncate text-[11px] uppercase tracking-wide text-text-muted">{label}</span>
      <span className={`truncate font-mono text-lg font-semibold ${tone || "text-text-main"}`}>{value}</span>
      {sub && <span className="truncate text-[11px] text-text-muted">{sub}</span>}
    </div>
  );
}

Kpi.propTypes = { label: PropTypes.string.isRequired, value: PropTypes.node, sub: PropTypes.node, tone: PropTypes.string };

function ChartCard({ title, children, action }) {
  return (
    <Card padding="xs" className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-text-main">{title}</h3>
        {action}
      </div>
      {children}
    </Card>
  );
}

ChartCard.propTypes = { title: PropTypes.string.isRequired, children: PropTypes.node, action: PropTypes.node };

/**
 * Details tab: KPIs, synced time-series charts (drag to zoom), a sortable breakdown and the
 * request list, all for one range and one set of filters.
 */
export const EMPTY_FILTERS = { provider: "", account: "", model: "", status: "", accountType: "" };

export default function UsageAnalytics({ range, onRangeChange, filters, onFiltersChange }) {
  const [bucket, setBucket] = useState("");
  const [groupBy, setGroupBy] = useState("model");
  const [sort, setSort] = useState({ key: "requests", dir: -1 });
  const [accountNames, setAccountNames] = useState({});
  const [zoomStack, setZoomStack] = useState([]);

  useEffect(() => {
    fetch("/api/providers")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setAccountNames(Object.fromEntries((d?.connections || []).map((c) => [c.id, c.name || c.email || c.id.slice(0, 8)]))))
      .catch(() => {});
  }, []);

  const [quotaKey, setQuotaKey] = useState("");
  const { data, loading, error } = useSeries(`/api/usage/series?${rangeParams(range, { ...filters, bucket, groupBy })}`);

  const setFilter = (key, value) => onFiltersChange({ ...filters, [key]: value, ...(key === "provider" ? { account: "" } : {}) });

  const zoom = (from, to) => {
    setZoomStack((s) => [...s, range]);
    setBucket("");
    onRangeChange({ preset: "custom", from, to });
  };
  const zoomOut = () => {
    const prev = zoomStack[zoomStack.length - 1];
    setZoomStack((s) => s.slice(0, -1));
    onRangeChange(prev);
  };

  const groupLabel = (key) => {
    if (groupBy === "model") return modelLabel(key, !filters.provider);
    if (groupBy === "account") return accountNames[key] || key || "—";
    if (groupBy === "status") return key === "ok" ? "OK" : `HTTP ${key}`;
    if (groupBy === "inputBand") return key.slice(2);
    return key || "—";
  };

  const rows = useMemo(() => {
    if (!data) return [];
    const withRates = data.breakdown.map((r) => ({
      ...r, errorRate: r.requests ? r.errors / r.requests : null, hitRate: cacheHitRate(r),
      quota7d: r.quota?.["7d"] || null, quota5h: r.quota?.["5h"] || null,
    }));
    return withRates.sort((a, b) => ((a[sort.key] ?? -1) - (b[sort.key] ?? -1)) * sort.dir);
  }, [data, sort]);

  const quotaLabel = (k) => {
    const [acc, w] = k.split("|");
    return `${accountNames[acc] || acc.slice(0, 8)} ${w}`;
  };
  // Keys ordered by account then window; default nerf chart key = most quota moved.
  const quotaKeys = useMemo(() => [...(data?.quotaKeys || [])].sort((a, b) => {
    const [aa, aw] = a.split("|");
    const [ba, bw] = b.split("|");
    return aa.localeCompare(ba) || WINDOW_ORDER.indexOf(aw) - WINDOW_ORDER.indexOf(bw);
  }), [data]);
  const topQuotaKey = useMemo(() => {
    const rise = {};
    for (const b of data?.buckets || []) for (const [k, v] of Object.entries(b.quota?.rise || {})) rise[k] = (rise[k] || 0) + v;
    const ranked = Object.keys(rise).sort((a, b) => rise[b] - rise[a]);
    return ranked.find((k) => k.endsWith("|7d")) || ranked[0] || "";
  }, [data]);
  const activeQuotaKey = quotaKeys.includes(quotaKey) ? quotaKey : topQuotaKey;
  const perPct = useMemo(() => {
    let rise = 0;
    let tokens = 0;
    for (const b of data?.buckets || []) {
      rise += b.quota?.rise?.[activeQuotaKey] || 0;
      tokens += sumTokens(b.quota?.stepTokens?.[activeQuotaKey]);
    }
    return rise ? tokens / (rise * 100) : null;
  }, [data, activeQuotaKey]);
  const markers = (data?.quotaEvents || []).filter((e) => e.early).map((e) => ({
    t: e.t,
    label: `${quotaLabel(e.key)} early reset`,
    color: "#f97316",
  }));
  const breakdownColumns = BREAKDOWN_COLUMNS.filter((c) => !c.accountOnly || groupBy === "account");

  const t = data?.totals;
  const facets = data?.facets || { providers: [], models: [], accounts: [] };
  const activeFilters = Object.values(filters).some(Boolean);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card padding="xs" className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-text-muted">
          Granularity
          <select aria-label="Granularity" value={bucket} onChange={(e) => setBucket(e.target.value)} className={selectClass}>
            {GRANULARITY.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs text-text-muted">
          Provider
          <select aria-label="Provider" value={filters.provider} onChange={(e) => setFilter("provider", e.target.value)} className={selectClass}>
            <option value="">All</option>
            {facets.providers.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs text-text-muted">
          Account
          <select aria-label="Account" value={filters.account} onChange={(e) => setFilter("account", e.target.value)} className={selectClass}>
            <option value="">All</option>
            {facets.accounts.map((a) => <option key={a} value={a}>{accountNames[a] || a.slice(0, 8)}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs text-text-muted">
          Model
          <select aria-label="Model" value={filters.model} onChange={(e) => setFilter("model", e.target.value)} className={`${selectClass} max-w-[220px]`}>
            <option value="">All</option>
            {facets.models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs text-text-muted">
          Account type
          <select aria-label="Account type" value={filters.accountType || ""} onChange={(e) => setFilter("accountType", e.target.value)} className={selectClass}>
            <option value="">All</option>
            <option value="oauth">Subscription (OAuth)</option>
            <option value="apikey">API key</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs text-text-muted">
          Status
          <select aria-label="Status" value={filters.status} onChange={(e) => setFilter("status", e.target.value)} className={selectClass}>
            <option value="">All</option>
            <option value="ok">Succeeded</option>
            <option value="error">Failed</option>
          </select>
        </label>
        {activeFilters && (
          <button type="button" onClick={() => onFiltersChange(EMPTY_FILTERS)} className="text-xs text-primary hover:underline">
            Clear filters
          </button>
        )}
        <div className="ml-auto flex items-center gap-2 text-xs text-text-muted">
          {loading && <span className="material-symbols-outlined animate-spin text-[16px]" aria-label="Loading">progress_activity</span>}
          {data && <span>{rangeLabel(range)} · per {fmtBucket(data.bucketMs)} · drag a chart to zoom</span>}
          {zoomStack.length > 0 && (
            <button type="button" onClick={zoomOut} className="flex items-center gap-0.5 rounded-md border border-border px-2 py-0.5 text-text-main hover:bg-surface-2">
              <span className="material-symbols-outlined text-[14px]">zoom_out</span>Zoom out
            </button>
          )}
        </div>
      </Card>

      {error && <Card padding="xs" className="text-sm text-red-500">Could not load analytics: {error}</Card>}

      {!data ? (
        !error && <div className="flex h-48 items-center justify-center text-sm text-text-muted">Loading...</div>
      ) : (
        <div className={`flex min-w-0 flex-col gap-4 ${loading ? "opacity-60 transition-opacity" : ""}`}>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Kpi label="Requests" value={fmtTokens(t.requests)} sub={`${fmtTokens(t.requests - t.errors)} ok`} />
            <Kpi label="Failed" value={fmtTokens(t.errors)} sub={`${fmtPct(t.requests ? t.errors / t.requests : null)} fail rate`} tone={t.errors ? "text-red-500" : undefined} />
            <Kpi label="Input" value={fmtTokens(t.input)} sub={`${fmtTokens(t.reasoning)} reasoning out`} />
            <Kpi label="Cache read" value={fmtTokens(t.cached)} sub={`${fmtPct(cacheHitRate(t))} of input`} tone="text-green-600 dark:text-green-400" />
            <Kpi label="Cache write" value={fmtTokens(t.cacheWrite)} sub={`${fmtPct(t.input ? t.cacheWrite / t.input : null)} of input`} />
            <Kpi label="Output" value={fmtTokens(t.output)} />
            <Kpi label="Cost" value={fmtCost(t.cost)} sub={t.requests ? `${fmtCost(t.cost / t.requests)} / request` : undefined} />
            <Kpi label="Latency p50" value={fmtDuration(t.p50)} />
            <Kpi label="Latency p95" value={fmtDuration(t.p95)} />
            <Kpi label="Latency p99" value={fmtDuration(t.p99)} />
            <Kpi label="TTFT p50" value={fmtDuration(t.ttftP50)} />
            <Kpi label="TTFT p95" value={fmtDuration(t.ttftP95)} />
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
            <ChartCard title="Tokens by type"><SeriesChart data={data} view={CHART_VIEWS.tokens} syncId="usage" onZoom={zoom} /></ChartCard>
            <ChartCard title="Cache hit rate"><SeriesChart data={data} view={CHART_VIEWS.cache} syncId="usage" onZoom={zoom} /></ChartCard>
            <ChartCard title="Requests"><SeriesChart data={data} view={CHART_VIEWS.requests} syncId="usage" onZoom={zoom} /></ChartCard>
            <ChartCard title="Latency"><SeriesChart data={data} view={CHART_VIEWS.latency} syncId="usage" onZoom={zoom} /></ChartCard>
            <ChartCard title="Cost"><SeriesChart data={data} view={CHART_VIEWS.cost} syncId="usage" onZoom={zoom} /></ChartCard>
            <ChartCard title="Quota used" action={<span className="text-[11px] text-text-muted">⟲ = early reset (provider reset before schedule)</span>}>
              {quotaKeys.length
                ? <SeriesChart key={quotaKeys.join()} data={data} view={quotaLevelView(data, quotaLabel, quotaKeys)} syncId="usage" onZoom={zoom} markers={markers} />
                : <div className="flex h-[220px] items-center justify-center text-sm text-text-muted">No quota data in this range (recorded since Dec 13)</div>}
            </ChartCard>
            <ChartCard
              title="Tokens per 1% quota"
              action={quotaKeys.length > 0 && (
                <span className="flex items-center gap-2">
                  <span className="text-[11px] text-text-muted" title="Total tokens divided by quota points in this range. Falling = each 1% buys fewer tokens.">
                    avg {perPct == null ? "—" : fmtTokens(perPct)}
                  </span>
                  <select aria-label="Quota window" value={activeQuotaKey} onChange={(e) => setQuotaKey(e.target.value)} className={`${selectClass} max-w-[200px]`}>
                    {quotaKeys.map((k) => <option key={k} value={k}>{quotaLabel(k)}</option>)}
                  </select>
                </span>
              )}
            >
              {activeQuotaKey
                ? <SeriesChart key={activeQuotaKey} data={data} view={tokensPerPctView(activeQuotaKey)} syncId="usage" onZoom={zoom} markers={markers.filter((m) => m.label.startsWith(quotaLabel(activeQuotaKey)))} />
                : <div className="flex h-[220px] items-center justify-center text-sm text-text-muted">No quota steps in this range</div>}
            </ChartCard>
            <ChartCard
              title={`Tokens by ${GROUPS.find((g) => g.value === groupBy)?.label.toLowerCase()}`}
              action={
                <select aria-label="Group by" value={groupBy} onChange={(e) => setGroupBy(e.target.value)} className={selectClass}>
                  {GROUPS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
                </select>
              }
            >
              <SeriesChart key={groupBy} data={data} view={groupView(data, groupBy === "status" ? "requests" : "tokens", groupLabel)} syncId="usage" onZoom={zoom} />
            </ChartCard>
          </div>

          <Card padding="none" className="min-w-0 overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-2">
              <h3 className="text-sm font-semibold text-text-main">Breakdown by {GROUPS.find((g) => g.value === groupBy)?.label.toLowerCase()}</h3>
              <span className="text-xs text-text-muted">{rows.length} rows</span>
            </div>
            <div className="max-h-[480px] overflow-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-surface">
                  <tr className="border-b border-border-subtle text-left text-text-muted">
                    <th className="px-3 py-2 font-medium">{GROUPS.find((g) => g.value === groupBy)?.label}</th>
                    {breakdownColumns.map((c) => (
                      <th key={c.key} className="px-3 py-2 text-right font-medium" aria-sort={sort.key === c.key ? (sort.dir > 0 ? "ascending" : "descending") : "none"}>
                        <button
                          type="button"
                          onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? -s.dir : -1 }))}
                          className="inline-flex items-center gap-0.5 hover:text-text-main"
                        >
                          {c.label}
                          {sort.key === c.key && <span className="material-symbols-outlined text-[12px]">{sort.dir > 0 ? "arrow_upward" : "arrow_downward"}</span>}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key} className="border-b border-border-subtle/60 hover:bg-surface-2">
                      <td className="max-w-[280px] truncate px-3 py-1.5 font-mono" title={r.key}>{groupLabel(r.key)}</td>
                      {breakdownColumns.map((c) => (
                        <td key={c.key} className={`px-3 py-1.5 text-right font-mono ${c.key === "errors" && r.errors ? "text-red-500" : ""}`}>{c.fmt(r[c.key])}</td>
                      ))}
                    </tr>
                  ))}
                  {!rows.length && (
                    <tr><td colSpan={breakdownColumns.length + 1} className="px-3 py-6 text-center text-text-muted">No requests in this range</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          <RequestsTable range={range} filters={filters} accountNames={accountNames} title="Requests in range" />

          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-text-main">Captured request bodies <span className="font-normal text-text-muted">(only when observability is on; latest kept)</span></h3>
            {/* key resets pagination when the range or provider changes */}
            <RequestDetailsTab key={`${data.from}-${data.to}-${filters.provider}`} from={data.from} to={data.to} provider={filters.provider} />
          </div>
        </div>
      )}
    </div>
  );
}

UsageAnalytics.propTypes = {
  range: PropTypes.shape({ preset: PropTypes.string.isRequired, from: PropTypes.number, to: PropTypes.number }).isRequired,
  onRangeChange: PropTypes.func.isRequired,
  filters: PropTypes.shape({ provider: PropTypes.string, account: PropTypes.string, model: PropTypes.string, status: PropTypes.string, accountType: PropTypes.string }).isRequired,
  onFiltersChange: PropTypes.func.isRequired,
};
