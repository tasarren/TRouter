"use client";

import PropTypes from "prop-types";
import Card from "@/shared/components/Card";

export const EMPTY_FILTERS = { provider: "", account: "", model: "", status: "", accountType: "", source: "" };

export const usageProviderLabel = (provider) => provider === "google-ai-plan" ? "Google AI Ultra (OpenCode)" : provider;

export const GRANULARITY = [
  { value: "", label: "Auto" },
  { value: "1000", label: "1s" },
  { value: "10000", label: "10s" },
  { value: "60000", label: "1m" },
  { value: "300000", label: "5m" },
  { value: "900000", label: "15m" },
  { value: "3600000", label: "1h" },
  { value: "86400000", label: "1d" },
];

/** id -> display name; names shared by several accounts get their provider appended. */
export function accountLabels(connections = []) {
  const base = (c) => c.name || c.email || c.id.slice(0, 8);
  const count = {};
  for (const c of connections) count[base(c)] = (count[base(c)] || 0) + 1;
  return Object.fromEntries(connections.map((c) => [c.id, count[base(c)] > 1 ? `${base(c)} (${c.provider})` : base(c)]));
}

export const selectClass = "h-8 rounded-md border border-border bg-surface px-2 text-xs text-text-main focus:outline-none focus:ring-2 focus:ring-primary/40";

/** Filters shared by the Overview and Details tabs. Facets come from /api/usage/series. */
export default function FilterBar({ filters, onFiltersChange, facets, accountNames, bucket, onBucketChange, loading, status, action }) {
  const setFilter = (key, value) => onFiltersChange({ ...filters, [key]: value, ...(key === "provider" ? { account: "" } : {}) });
  const activeFilters = Object.values(filters).some(Boolean);
  return (
    <Card padding="xs" className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1.5 text-xs text-text-muted">
        Granularity
        <select aria-label="Granularity" value={bucket} onChange={(e) => onBucketChange(e.target.value)} className={selectClass}>
          {GRANULARITY.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-1.5 text-xs text-text-muted">
        Provider
        <select aria-label="Provider" value={filters.provider} onChange={(e) => setFilter("provider", e.target.value)} className={selectClass}>
          <option value="">All</option>
          {facets.providers.map((p) => <option key={p} value={p}>{usageProviderLabel(p)}</option>)}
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
        Source
        <select aria-label="Source" value={filters.source || ""} onChange={(e) => setFilter("source", e.target.value)} className={selectClass}>
          <option value="">All</option>
          <option value="trouter">TRouter</option>
          <option value="opencode">Direct OpenCode</option>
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
        {status}
        {action}
      </div>
    </Card>
  );
}

FilterBar.propTypes = {
  filters: PropTypes.object.isRequired,
  onFiltersChange: PropTypes.func.isRequired,
  facets: PropTypes.shape({ providers: PropTypes.array, models: PropTypes.array, accounts: PropTypes.array }).isRequired,
  accountNames: PropTypes.object.isRequired,
  bucket: PropTypes.string.isRequired,
  onBucketChange: PropTypes.func.isRequired,
  loading: PropTypes.bool,
  status: PropTypes.node,
  action: PropTypes.node,
};
