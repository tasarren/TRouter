import { NextResponse } from "next/server";
import { getUsageRequests, resolveRange, USAGE_PERIODS } from "@/lib/usageDb";
import { getAdapter } from "@/lib/db/driver.js";

export const dynamic = "force-dynamic";

const PAGE_SIZES = [10, 20, 50, 100];

// GET /api/usage/requests?period=24h | from&to [&provider&account&model&status&page&pageSize&sort&dir]
export async function GET(request) {
  try {
    const q = new URL(request.url).searchParams;
    let range;
    if (q.has("from") || q.has("to")) {
      const from = Number(q.get("from"));
      const to = Number(q.get("to"));
      if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return NextResponse.json({ error: "Invalid range" }, { status: 400 });
      range = { from, to };
    } else {
      const period = q.get("period") || "24h";
      if (!USAGE_PERIODS.includes(period)) return NextResponse.json({ error: "Invalid range" }, { status: 400 });
      range = resolveRange(period, await getAdapter());
    }
    const source = q.get("source") || "";
    if (!["", "opencode", "trouter"].includes(source)) return NextResponse.json({ error: "Invalid source" }, { status: 400 });
    const status = q.get("status") || "";
    if (status && status !== "ok" && status !== "error") return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    const page = Math.max(1, Math.floor(Number(q.get("page")) || 1));
    const pageSize = PAGE_SIZES.includes(Number(q.get("pageSize"))) ? Number(q.get("pageSize")) : 20;

    return NextResponse.json(await getUsageRequests({
      ...range, source, status, page, pageSize,
      provider: q.get("provider") || "", connectionId: q.get("account") || "", model: q.get("model") || "",
      accountType: ["oauth", "apikey"].includes(q.get("accountType")) ? q.get("accountType") : "",
      sort: q.get("sort") || "timestamp", dir: q.get("dir") === "asc" ? "asc" : "desc",
    }));
  } catch (error) {
    console.error("[API] Failed to get usage requests:", error);
    return NextResponse.json({ error: "Failed to fetch requests" }, { status: 500 });
  }
}
