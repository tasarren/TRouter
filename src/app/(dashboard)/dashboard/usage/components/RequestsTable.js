"use client";

import { useEffect, useState } from "react";
import PropTypes from "prop-types";
import Card from "@/shared/components/Card";
import Pagination from "@/shared/components/Pagination";
import { usePrivate } from "@/store/privacyStore";
import { fmtTokens, rangeParams, fmtCost, fmtDuration } from "./usageRange";
import { usageProviderLabel } from "./FilterBar";

const WINDOW_ORDER = ["5h", "7d", "7d_oi"];
const byWindow = (q) => Object.keys(q || {}).sort((a, b) => (WINDOW_ORDER.indexOf(a) + 1 || 9) - (WINDOW_ORDER.indexOf(b) + 1 || 9));
const pct = (n) => `${Math.round(n * 100)}%`;
// Quota share in percentage points; below 0.01 pt shows as "<0.01".
const pts = (n) => (n >= 0.0001 ? `${(n * 100).toFixed(n * 100 < 1 ? 2 : 1)}` : "<0.01");

const timeFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

// Sortable columns map to /api/usage/requests sort keys.
const SORTABLE = { timestamp: "timestamp", input: "input", output: "output", cost: "cost", latency: "latency" };

function QuotaAfter({ quota, pending }) {
  const keys = byWindow(quota);
  if (!keys.length) return <span className="text-text-muted">—</span>;
  return (
    <span className="whitespace-nowrap" title={pending ? "Latest request on this account: levels as of its start" : undefined}>
      {keys.map((k) => (
        <span key={k} className="mr-1.5 last:mr-0">
          <span className="text-text-muted">{k}</span> <span className={quota[k].used >= 0.9 ? "text-red-500" : quota[k].used >= 0.7 ? "text-amber-500" : ""}>{pct(quota[k].used)}</span>
        </span>
      ))}
    </span>
  );
}

QuotaAfter.propTypes = { quota: PropTypes.object, pending: PropTypes.bool };

function QuotaUsed({ used }) {
  const keys = byWindow(used).filter((k) => used[k] > 0);
  if (!used) return <span className="text-text-muted">—</span>;
  if (!keys.length) return <span className="text-text-muted" title="No quota step measured in this hour">0</span>;
  return (
    <span className="whitespace-nowrap" title="Estimated: quota rise in this hour on this account, split by token weight (percentage points)">
      {keys.map((k) => (
        <span key={k} className="mr-1.5 last:mr-0"><span className="text-text-muted">{k}</span> ≈{pts(used[k])}</span>
      ))}
    </span>
  );
}

QuotaUsed.propTypes = { used: PropTypes.object };

/**
 * Permanent request list from usageHistory with quota levels and ≈quota used per request.
 * `compact` drops the less used columns (Overview); Details shows all of them.
 */
export default function RequestsTable({ range, filters, accountNames = {}, compact = false, title = "Requests" }) {
  const priv = usePrivate();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [sort, setSort] = useState({ key: "timestamp", dir: "desc" });
  const [result, setResult] = useState({ url: null, data: null, error: "" });

  const url = `/api/usage/requests?${rangeParams(range, { ...filters, page, pageSize, sort: sort.key, dir: sort.dir })}`;
  // Back to page 1 when the range or filters change (state reset during render, not in an effect).
  const filterKey = `${JSON.stringify(range)}|${JSON.stringify(filters)}`;
  const [seenKey, setSeenKey] = useState(filterKey);
  if (seenKey !== filterKey) { setSeenKey(filterKey); setPage(1); }

  useEffect(() => {
    let cancelled = false;
    fetch(url)
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error((await r.json().catch(() => null))?.error || r.statusText))))
      .then((data) => { if (!cancelled) setResult({ url, data, error: "" }); })
      .catch((e) => { if (!cancelled) setResult((prev) => ({ url, data: prev.data, error: e.message || "Request failed" })); });
    return () => { cancelled = true; };
  }, [url]);

  const { data, error } = result;
  const loading = result.url !== url;
  const toggleSort = (key) => setSort((s) => ({ key, dir: s.key === key && s.dir === "desc" ? "asc" : "desc" }));

  const head = (label, key, align = "right") => (
    <th className={`px-2 py-2 font-medium ${align === "right" ? "text-right" : "text-left"}`} aria-sort={sort.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
      {SORTABLE[key] ? (
        <button type="button" onClick={() => toggleSort(key)} className="inline-flex items-center gap-0.5 hover:text-text-main">
          {label}
          {sort.key === key && <span className="material-symbols-outlined text-[12px]">{sort.dir === "asc" ? "arrow_upward" : "arrow_downward"}</span>}
        </button>
      ) : label}
    </th>
  );

  const cols = compact ? 10 : 15;

  return (
    <Card padding="none" className="min-w-0 overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-2">
        <h3 className="text-sm font-semibold text-text-main">{title}</h3>
        <span className="flex items-center gap-2 text-xs text-text-muted">
          {loading && <span className="material-symbols-outlined animate-spin text-[14px]" aria-label="Loading">progress_activity</span>}
          {data && `${fmtTokens(data.total)} requests`}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border-subtle text-text-muted">
              <th className="w-4 px-2 py-2" aria-label="Status" />
              {head("Time", "timestamp", "left")}
              {head("Model", "model", "left")}
              {head("Account", "account", "left")}
              {head("In", "input")}
              {head("Cache read", "cached")}
              {!compact && head("Cache write", "cacheWrite")}
              {head("Out", "output")}
              {!compact && head("Reasoning", "reasoning")}
              {head("Cost", "cost")}
              {head("Quota after", "quotaAfter", "left")}
              {head("≈Quota used", "quotaUsed", "left")}
              {!compact && head("TTFT", "ttft")}
              {head("Latency", "latency")}
              {!compact && head("Endpoint", "endpoint", "left")}
            </tr>
          </thead>
          <tbody className={loading ? "opacity-60 transition-opacity" : undefined}>
            {error && !data && <tr><td colSpan={cols} className="px-3 py-6 text-center text-red-500">Could not load requests: {error}</td></tr>}
            {data?.items.map((r) => {
              const failed = r.status === "error";
              return (
                <tr key={r.id} className="border-b border-border-subtle/60 hover:bg-surface-2">
                  <td className="px-2 py-1.5">
                    <span className={`block size-1.5 rounded-full ${failed ? "bg-error" : "bg-success"}`} title={failed ? `Failed${r.statusCode ? ` (HTTP ${r.statusCode})` : ""}` : "OK"} />
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-text-muted">{timeFmt.format(new Date(r.timestamp))}</td>
                  <td className="max-w-[200px] truncate px-2 py-1.5 font-mono" title={`${r.provider}/${r.model}`}>
                    {r.model}
                    <span className="ml-1 text-[10px] text-text-muted">{usageProviderLabel(r.provider)}</span>
                    {r.source === "opencode" && <span className="ml-1 rounded bg-primary/10 px-1 text-[10px] text-primary">Direct OpenCode</span>}
                  </td>
                  <td className="max-w-[140px] truncate px-2 py-1.5" title={r.connectionId || undefined}>{r.connectionId ? priv(accountNames[r.connectionId] || r.connectionId.slice(0, 8)) : "—"}</td>
                  <td className="px-2 py-1.5 text-right font-mono">{fmtTokens(r.promptTokens)}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-green-600 dark:text-green-400">{r.cachedTokens ? fmtTokens(r.cachedTokens) : "—"}</td>
                  {!compact && <td className="px-2 py-1.5 text-right font-mono">{r.cacheWriteTokens ? fmtTokens(r.cacheWriteTokens) : "—"}</td>}
                  <td className="px-2 py-1.5 text-right font-mono">{fmtTokens(r.completionTokens)}</td>
                  {!compact && <td className="px-2 py-1.5 text-right font-mono">{r.reasoningTokens ? fmtTokens(r.reasoningTokens) : "—"}</td>}
                  <td className="px-2 py-1.5 text-right font-mono">{r.cost ? fmtCost(r.cost) : "—"}</td>
                  <td className="px-2 py-1.5 font-mono"><QuotaAfter quota={r.quotaAfter} pending={r.quotaPending} /></td>
                  <td className="px-2 py-1.5 font-mono"><QuotaUsed used={r.quotaUsed} /></td>
                  {!compact && <td className="px-2 py-1.5 text-right font-mono">{fmtDuration(r.ttftMs)}</td>}
                  <td className="px-2 py-1.5 text-right font-mono">{fmtDuration(r.latencyMs)}</td>
                  {!compact && <td className="max-w-[160px] truncate px-2 py-1.5 text-text-muted" title={r.endpoint || undefined}>{r.endpoint || "—"}</td>}
                </tr>
              );
            })}
            {data && !data.items.length && <tr><td colSpan={cols} className="px-3 py-6 text-center text-text-muted">No requests in this range</td></tr>}
          </tbody>
        </table>
      </div>
      {data?.total > 0 && (
        <div className="border-t border-border-subtle">
          <Pagination
            currentPage={page}
            pageSize={pageSize}
            totalItems={data.total}
            onPageChange={setPage}
            onPageSizeChange={(n) => { setPageSize(n); setPage(1); }}
          />
        </div>
      )}
    </Card>
  );
}

RequestsTable.propTypes = {
  range: PropTypes.shape({ preset: PropTypes.string.isRequired, from: PropTypes.number, to: PropTypes.number }).isRequired,
  filters: PropTypes.object.isRequired,
  accountNames: PropTypes.object,
  compact: PropTypes.bool,
  title: PropTypes.string,
};
