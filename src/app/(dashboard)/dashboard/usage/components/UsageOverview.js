"use client";

import { useEffect, useMemo, useState } from "react";
import PropTypes from "prop-types";
import dynamic from "next/dynamic";
import Card from "@/shared/components/Card";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { usePrivate } from "@/store/privacyStore";
import FilterBar, { accountLabels } from "./FilterBar";
import RequestsTable from "./RequestsTable";
import { SeriesChart, CHART_VIEWS, useSeries, quotaLevelView } from "./UsageChart";
import { fmtTokens, rangeParams, fmtCost, fmtPct, fmtBucket, cacheHitRate } from "./usageRange";

// Lazy: keeps @xyflow/react out of the initial bundle.
const ProviderTopology = dynamic(() => import("./ProviderTopology"), { ssr: false });

const VIEWS = [
  { value: "tokens", label: "Tokens" },
  { value: "requests", label: "Requests" },
  { value: "cost", label: "Cost" },
];
const isLLM = (id) => !AI_PROVIDERS[id]?.serviceKinds || AI_PROVIDERS[id].serviceKinds.includes("llm");

function Stat({ label, value, sub, tone }) {
  return (
    <Card className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
      <span className="truncate text-xs font-semibold uppercase text-text-muted">{label}</span>
      <span className={`truncate font-mono text-xl font-bold ${tone || "text-text-main"}`}>{value}</span>
      {sub && <span className="truncate text-xs text-text-muted">{sub}</span>}
    </Card>
  );
}

Stat.propTypes = { label: PropTypes.string.isRequired, value: PropTypes.node, sub: PropTypes.node, tone: PropTypes.string };

// Subscription accounts: lowest quota left among their windows, from the latest series levels.
function QuotaLeft({ data, accountNames }) {
  const priv = usePrivate();
  const rows = useMemo(() => {
    const latest = {};
    for (const b of data?.buckets || []) Object.assign(latest, b.quota?.levels || {});
    const byAccount = {};
    for (const [key, used] of Object.entries(latest)) {
      const [acc, w] = key.split("|");
      if (!byAccount[acc] || used > byAccount[acc].used) byAccount[acc] = { w, used };
    }
    return Object.entries(byAccount)
      .map(([acc, v]) => ({ acc, label: priv(accountNames[acc] || acc.slice(0, 8)), ...v }))
      .sort((a, b) => b.used - a.used);
  }, [data, accountNames, priv]);
  return (
    <Card className="flex min-w-0 flex-col gap-1 px-4 py-3">
      <span className="text-xs font-semibold uppercase text-text-muted">Quota left</span>
      {!rows.length && <span className="text-sm text-text-muted">No quota data in range</span>}
      <div className="flex max-h-24 flex-col gap-1 overflow-y-auto">
        {rows.map((r) => {
          const left = Math.max(0, 1 - r.used);
          const tone = left <= 0.1 ? "bg-red-500" : left <= 0.3 ? "bg-amber-500" : "bg-green-500";
          return (
            <div key={r.acc} className="flex items-center gap-2 text-xs" title={`${r.w} window: ${fmtPct(r.used)} used`}>
              <span className="w-20 truncate">{r.label}</span>
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                <span className={`block h-full ${tone}`} style={{ width: `${left * 100}%` }} />
              </span>
              <span className="w-16 text-right font-mono">{r.w} {fmtPct(left)}</span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

QuotaLeft.propTypes = { data: PropTypes.object, accountNames: PropTypes.object.isRequired };

/** Overview: five stats, live topology, one tokens/quota chart and the request list. */
export default function UsageOverview({ range, filters, onFiltersChange }) {
  const [bucket, setBucket] = useState("");
  const [view, setView] = useState("tokens");
  const [connections, setConnections] = useState(null);
  const [google, setGoogle] = useState(null);

  useEffect(() => {
    if (filters.source === "trouter" || (filters.provider && filters.provider !== "google-ai-plan")) return;
    const controller = new AbortController();
    const refresh = () => fetch("/api/usage/external-summary", { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        if (!controller.signal.aborted) setGoogle(data?.google ? { ...data.google, pilotEnded: Date.now() >= data.google.pilotEndsAt } : null);
      })
      .catch(() => {});
    void refresh();
    const timer = setInterval(refresh, 60_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [filters.source, filters.provider]);
  const [live, setLive] = useState({ activeRequests: [], recentRequests: [], errorProvider: "" });

  useEffect(() => {
    fetch("/api/providers")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setConnections(d?.connections || []))
      .catch(() => setConnections([]));
  }, []);

  // Live in-flight requests for the topology animation only.
  useEffect(() => {
    const qs = rangeParams({ preset: "today" }, { provider: filters.provider, account: filters.account });
    qs.delete("period");
    const es = new EventSource(`/api/usage/stream?${qs}`);
    es.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        setLive({ activeRequests: d.activeRequests || [], recentRequests: d.recentRequests || [], errorProvider: d.errorProvider || "" });
      } catch { /* ignore malformed frame */ }
    };
    return () => es.close();
  }, [filters.provider, filters.account]);

  const accountNames = useMemo(() => accountLabels(connections || []), [connections]);
  const topologyProviders = useMemo(() => {
    const seen = new Set();
    return (connections || []).filter((c) => {
      if (c.isActive === false || !isLLM(c.provider) || AI_PROVIDERS[c.provider]?.hidden || seen.has(c.provider)) return false;
      if (filters.provider && c.provider !== filters.provider) return false;
      seen.add(c.provider);
      return true;
    });
  }, [connections, filters.provider]);

  const { data, loading, error } = useSeries(`/api/usage/series?${rangeParams(range, { ...filters, bucket })}`);
  const t = data?.totals;
  const quotaLabel = (k) => {
    const [acc, w] = k.split("|");
    return `${accountNames[acc] || acc.slice(0, 8)} ${w}`;
  };
  const markers = (data?.quotaEvents || []).filter((e) => e.early).map((e) => ({ t: e.t, label: `${quotaLabel(e.key)} early reset`, color: "#f97316" }));

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <FilterBar
        filters={filters}
        onFiltersChange={onFiltersChange}
        facets={data?.facets || { providers: [], models: [], accounts: [] }}
        accountNames={accountNames}
        bucket={bucket}
        onBucketChange={setBucket}
        loading={loading}
      />
      {error && <Card padding="xs" className="text-sm text-red-500">Could not load usage: {error}</Card>}

      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Requests" value={t ? fmtTokens(t.requests) : "—"} sub={t && `${fmtPct(t.requests ? t.errors / t.requests : null)} failed`} />
        <Stat label="Input" value={t ? fmtTokens(t.input) : "—"} sub={t && `${fmtPct(cacheHitRate(t))} cache hit`} tone="text-primary" />
        <Stat label="Output" value={t ? fmtTokens(t.output) : "—"} tone="text-success" />
        <Stat label="Est. cost" value={t ? fmtCost(t.cost) : "—"} sub="API-priced; not subscription billing" tone="text-warning" />
        <QuotaLeft data={data} accountNames={accountNames} />
      </div>

      {google && (google.models?.length > 0 || google.limit) && filters.source !== "trouter" && (!filters.provider || filters.provider === "google-ai-plan") && (
        <Card className="flex min-w-0 flex-col gap-2 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">Google AI Ultra (OpenCode)</h3>
            <span className="rounded bg-primary/10 px-2 py-0.5 text-xs text-primary">
              {google.pilotEnded ? "Pilot ended" : "Beta · ends Jan 9, 2027"}
            </span>
          </div>
          <p className="text-xs text-text-muted">Reported this month: {fmtTokens(google.input)} input · {fmtTokens(google.output)} output. Remaining allowance unavailable.</p>
          {google.limit && <p className="text-xs text-text-muted">
            {google.limit.kind === "allowance" ? "Monthly allowance reached" : "Burst limit observed"}
            {google.limit.resetAt ? ` · resets ${new Date(google.limit.resetAt).toLocaleString()}` : ""}
          </p>}
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
            {google.models?.map(({ model, input, output }) => <li key={model}>{model}: {fmtTokens(input)} in · {fmtTokens(output)} out</li>)}
          </ul>
        </Card>
      )}

      <div className="grid min-w-0 grid-cols-1 gap-4 2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      {/* Mount once the provider list is known: the graph fits its view on first layout. */}
      {connections ? (
        <ProviderTopology
          providers={topologyProviders}
          activeRequests={live.activeRequests}
          lastProvider={live.recentRequests[0]?.provider || ""}
          errorProvider={live.errorProvider}
        />
      ) : <div className="h-[320px] rounded-lg border border-border sm:h-[480px]" />}

      <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-bg-subtle p-1" role="group" aria-label="Chart view">
            {VIEWS.map((v) => (
              <button
                key={v.value}
                type="button"
                aria-pressed={view === v.value}
                onClick={() => setView(v.value)}
                className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${view === v.value ? "bg-primary text-white shadow-sm" : "text-text-muted hover:bg-bg-hover hover:text-text"}`}
              >
                {v.label}
              </button>
            ))}
          </div>
          {data && <span className="ml-auto text-xs text-text-muted">per {fmtBucket(data.bucketMs)} · ⟲ = early quota reset</span>}
        </div>
        {data ? (
          <div className={`flex flex-col gap-2 ${loading ? "opacity-60 transition-opacity" : ""}`}>
            <SeriesChart key={view} data={data} view={CHART_VIEWS[view]} syncId="overview" markers={markers} />
            {data.quotaKeys?.length > 0 && (
              <SeriesChart data={data} view={quotaLevelView(data, quotaLabel)} height={160} syncId="overview" markers={markers} />
            )}
          </div>
        ) : (
          <div className="flex h-48 items-center justify-center text-sm text-text-muted">Loading...</div>
        )}
      </Card>
      </div>

      <RequestsTable range={range} filters={filters} accountNames={accountNames} compact title="Recent requests" />
    </div>
  );
}

UsageOverview.propTypes = {
  range: PropTypes.shape({ preset: PropTypes.string.isRequired, from: PropTypes.number, to: PropTypes.number }).isRequired,
  filters: PropTypes.object.isRequired,
  onFiltersChange: PropTypes.func.isRequired,
};
