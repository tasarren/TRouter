import { NextResponse } from "next/server";
import { getUsageSeries, resolveRange, USAGE_PERIODS, SERIES_BUCKETS_MS, SERIES_GROUPS } from "@/lib/usageDb";
import { getAdapter } from "@/lib/db/driver.js";

export const dynamic = "force-dynamic";

// GET /api/usage/series?period=24h | from=<ms>&to=<ms> [&bucket=<ms>&groupBy=model&provider&account&model&status]
export async function GET(request) {
  try {
    const q = new URL(request.url).searchParams;
    const range = await parseRange(q);
    if (!range) return NextResponse.json({ error: "Invalid range" }, { status: 400 });

    const bucket = q.get("bucket") ? Number(q.get("bucket")) : null;
    if (bucket != null && !SERIES_BUCKETS_MS.includes(bucket)) return NextResponse.json({ error: "Invalid bucket" }, { status: 400 });
    const groupBy = q.get("groupBy") || "model";
    if (!SERIES_GROUPS.includes(groupBy)) return NextResponse.json({ error: "Invalid groupBy" }, { status: 400 });
    const source = q.get("source") || "";
    if (!["", "opencode", "trouter"].includes(source)) return NextResponse.json({ error: "Invalid source" }, { status: 400 });
    const status = q.get("status") || "";
    if (status && status !== "ok" && status !== "error") return NextResponse.json({ error: "Invalid status" }, { status: 400 });

    return NextResponse.json(await getUsageSeries({
      ...range, bucketMs: bucket, groupBy, source, status,
      provider: q.get("provider") || "", connectionId: q.get("account") || "", model: q.get("model") || "",
      accountType: ["oauth", "apikey"].includes(q.get("accountType")) ? q.get("accountType") : "",
    }));
  } catch (error) {
    console.error("[API] Failed to get usage series:", error);
    return NextResponse.json({ error: "Failed to fetch usage series" }, { status: 500 });
  }
}

// Custom from/to (epoch ms) wins over a preset period. Returns null when invalid.
async function parseRange(q) {
  if (q.has("from") || q.has("to")) {
    const from = Number(q.get("from"));
    const to = Number(q.get("to"));
    return Number.isFinite(from) && Number.isFinite(to) && from < to ? { from, to } : null;
  }
  const period = q.get("period") || "24h";
  if (!USAGE_PERIODS.includes(period)) return null;
  return resolveRange(period, await getAdapter());
}
