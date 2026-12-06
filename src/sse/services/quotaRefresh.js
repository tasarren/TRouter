// Keeps reset-first fed when an account has not served recently (no fresh headers):
// fire-and-forget usage-API reads, at most one per account every REFRESH_MS.
import { getUsageForProvider } from "open-sse/services/usage.js";
import { getQuotaSnapshot, recordQuotaUsage } from "open-sse/services/quotaSnapshot.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";

const REFRESH_MS = 5 * 60 * 1000;
const FRESH_MS = 10 * 60 * 1000;
const lastTry = new Map(); // connectionId -> ms

export function warmQuotaSnapshots(connections, now = Date.now()) {
  for (const c of connections) {
    const snap = getQuotaSnapshot(c.id, now);
    if (snap && now - snap.at < FRESH_MS) continue;
    if (now - (lastTry.get(c.id) || 0) < REFRESH_MS) continue;
    lastTry.set(c.id, now);
    refresh(c).catch(() => {});
  }
}

async function refresh(c) {
  const proxy = await resolveConnectionProxyConfig(c.providerSpecificData || {});
  // ponytail: stored token only; an expired token just yields no data until the next
  // request refreshes it (the usage route does the refresh dance, not this path).
  const usage = await getUsageForProvider(c, { ...proxy, strictProxy: false });
  recordQuotaUsage(c.provider, c.id, usage);
}
