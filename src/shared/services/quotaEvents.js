// Early quota reset notifications. Listens to quotaSnapshot and writes one notification per
// provider-made early reset. Resets TRouter spent itself are skipped (the spender notifies).
import { onEarlyReset, seedQuotaSnapshot } from "open-sse/services/quotaSnapshot.js";
import { addNotification } from "@/lib/db/repos/notificationsRepo.js";
import { getAdapter } from "@/lib/db/driver.js";
import { parseQuota } from "@/lib/db/repos/usageRepo.js";

const g = (globalThis.__trouterQuotaEvents ??= { started: false });
const SEED_LOOKBACK_MS = 8 * 24 * 3600 * 1000;
const pct = (n) => `${Math.round(n * 100)}%`;

async function connectionName(db, id) {
  const row = db.get(`SELECT name, email FROM providerConnections WHERE id = ?`, [id]);
  return row?.name || row?.email || id.slice(0, 8);
}

async function handle(event) {
  if (event.own) return;
  const db = await getAdapter();
  const name = await connectionName(db, event.connectionId);
  const early = event.resetAt - event.at;
  const hours = Math.round(early / 3600000);
  await addNotification({
    kind: "quota.early_reset",
    connectionId: event.connectionId,
    title: `${name}: ${event.window} quota reset early`,
    body: `${event.provider} reset the ${event.window} window ${hours >= 1 ? `${hours} h` : `${Math.round(early / 60000)} min`} before schedule: usage went from ${pct(event.from)} used to ${pct(event.to)} used.`,
    data: event,
    // One per account, window and cycle, even when several processes see the drop.
    dedupeKey: `early_reset:${event.connectionId}:${event.window}:${event.resetAt}`,
  });
}

// Last stored quota per account, so a reset during downtime is caught on the next response.
async function seed() {
  const db = await getAdapter();
  const rows = db.all(
    `SELECT h.provider, h.connectionId, h.timestamp, h.meta FROM usageHistory h
     JOIN (SELECT connectionId, MAX(id) AS id FROM usageHistory
           WHERE timestamp >= ? AND meta LIKE '%quotaAfter%' GROUP BY connectionId) last ON last.id = h.id`,
    [new Date(Date.now() - SEED_LOOKBACK_MS).toISOString()]
  );
  for (const r of rows) {
    let meta = {};
    try { meta = JSON.parse(r.meta || "{}"); } catch { /* skip */ }
    const windows = parseQuota(meta.quotaAfter);
    const live = Object.fromEntries(Object.entries(windows).filter(([, w]) => !w.resetAt || w.resetAt > Date.now()));
    seedQuotaSnapshot(r.provider, r.connectionId, live, Date.parse(r.timestamp));
  }
}

export async function startQuotaEvents() {
  if (g.started) return;
  g.started = true;
  onEarlyReset((e) => { handle(e).catch((err) => console.warn("[QuotaEvents] notify failed:", err.message)); });
  await seed().catch((err) => console.warn("[QuotaEvents] seed failed:", err.message));
}
