import { NextResponse } from "next/server";
import { listNotifications, markNotificationsRead } from "@/lib/db/repos/notificationsRepo.js";

export const dynamic = "force-dynamic";

// GET /api/notifications -> { unread, items }. Dashboard auth via dashboardGuard (/api/* deny-by-default).
export async function GET() {
  try {
    return NextResponse.json(await listNotifications());
  } catch (error) {
    console.error("[API] notifications list failed:", error);
    return NextResponse.json({ error: "Failed to load notifications" }, { status: 500 });
  }
}

// POST /api/notifications { read: [ids] | "all" }
export async function POST(request) {
  const body = await request.json().catch(() => null);
  const read = body?.read;
  if (read !== "all" && !Array.isArray(read)) return NextResponse.json({ error: "Expected { read: [ids] | \"all\" }" }, { status: 400 });
  try {
    await markNotificationsRead(read);
    return NextResponse.json(await listNotifications());
  } catch (error) {
    console.error("[API] notifications update failed:", error);
    return NextResponse.json({ error: "Failed to update notifications" }, { status: 500 });
  }
}
