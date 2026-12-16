"use client";

import { Suspense, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { RequestLogger, CardSkeleton, SegmentedControl } from "@/shared/components";
import UsageOverview from "./components/UsageOverview";
import UsageAnalytics, { EMPTY_FILTERS } from "./components/UsageAnalytics";
import RangePicker from "./components/RangePicker";
import { DEFAULT_RANGE } from "./components/usageRange";

export default function UsagePage() {
  return (
    <Suspense fallback={<CardSkeleton />}>
      <UsageContent />
    </Suspense>
  );
}

function UsageContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  // ?from&to (epoch ms) and ?account preset the view, e.g. from a quota spike notification.
  const [range, setRange] = useState(() => {
    const from = Number(searchParams.get("from"));
    const to = Number(searchParams.get("to"));
    return Number.isFinite(from) && Number.isFinite(to) && from > 0 && from < to ? { preset: "custom", from, to } : DEFAULT_RANGE;
  });
  // Shared by Overview and Details so switching tabs keeps the same view.
  const [filters, setFilters] = useState(() => ({ ...EMPTY_FILTERS, account: searchParams.get("account") || "", source: searchParams.get("source") === "opencode" ? "opencode" : "" }));

  const tabFromUrl = searchParams.get("tab");
  const activeTab = tabFromUrl && ["overview", "logs", "details"].includes(tabFromUrl)
    ? tabFromUrl
    : "overview";

  const handleTabChange = (value) => {
    if (value === activeTab) return;
    const params = new URLSearchParams(searchParams);
    params.set("tab", value);
    router.push(`/dashboard/usage?${params.toString()}`, { scroll: false });
  };

  return (
    <div className="flex min-w-0 flex-col gap-6 px-1 sm:px-0">
      {/* Tabs + time range on the same row; the range is shared by both tabs */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <SegmentedControl
          options={[
            { value: "overview", label: "Overview" },
            { value: "details", label: "Details" },
          ]}
          value={activeTab}
          onChange={handleTabChange}
          className="w-full sm:w-auto"
        />
        {activeTab !== "logs" && <RangePicker value={range} onChange={setRange} />}
      </div>

      {activeTab === "overview" && (
        <UsageOverview range={range} filters={filters} onFiltersChange={setFilters} />
      )}
      {activeTab === "logs" && <RequestLogger />}
      {activeTab === "details" && <UsageAnalytics range={range} onRangeChange={setRange} filters={filters} onFiltersChange={setFilters} />}
    </div>
  );
}
