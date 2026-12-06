import { NextResponse } from "next/server";
import { getUsageStats, USAGE_PERIODS } from "@/lib/usageDb";

export const dynamic = "force-dynamic";

// GET /api/usage/stats?period=7d | from=<ms>&to=<ms> [&provider&account]
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const period = searchParams.get("period") || "7d";
    const from = searchParams.has("from") ? Number(searchParams.get("from")) : null;
    const to = searchParams.has("to") ? Number(searchParams.get("to")) : null;
    const custom = from != null || to != null;

    if (custom ? !(Number.isFinite(from) && Number.isFinite(to) && from < to) : !USAGE_PERIODS.includes(period)) {
      return NextResponse.json({ error: "Invalid period" }, { status: 400 });
    }

    const stats = await getUsageStats(period, {
      provider: searchParams.get("provider") || "",
      connectionId: searchParams.get("account") || "",
      ...(custom ? { from, to } : {}),
    });
    return NextResponse.json(stats);
  } catch (error) {
    console.error("[API] Failed to get usage stats:", error);
    return NextResponse.json({ error: "Failed to fetch usage stats" }, { status: 500 });
  }
}
