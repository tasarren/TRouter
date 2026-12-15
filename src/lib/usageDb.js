// Shim → re-export from new SQLite-based DB layer (src/lib/db/)
export {
  statsEmitter, trackPendingRequest, getActiveRequests,
  saveRequestUsage, getUsageHistory, getUsageStats, getUsageSeries, getUsageRequests, resolveRange, pickBucketMs,
  USAGE_PERIODS, SERIES_BUCKETS_MS, SERIES_GROUPS,
  appendRequestLog, getRecentLogs,
  saveRequestDetail, getRequestDetails, getRequestDetailById,
} from "@/lib/db/index.js";
