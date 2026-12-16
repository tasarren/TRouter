// Early quota reset notifications. Listens to quotaSnapshot and writes one notification per
// provider-made early reset. Resets TRouter spent itself are skipped (the spender notifies).
import { onEarlyReset, onQuotaSpike, seedQuotaSnapshot } from "open-sse/services/quotaSnapshot.js";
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

// A spike's requests: rows on this account that finished since the previous quota reading
// (headers lag one request, so the charge shows on the next response). Cold cache = low hit.
const SPIKE_LOOKBACK_MS = 60 * 1000;
const SPIKE_BUCKET_MS = 10 * 60 * 1000;
const COLD_HIT = 0.5;
const tok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`);

export async function handleSpike(event) {
  const db = await getAdapter();
  const name = await connectionName(db, event.connectionId);
  const from = new Date(event.since - SPIKE_LOOKBACK_MS).toISOString();
  const to = new Date(event.at).toISOString();
  const rows = db.all(
    `SELECT id, timestamp, model, promptTokens, cachedTokens, cacheWriteTokens, completionTokens FROM usageHistory
     WHERE connectionId = ? AND externalEventId IS NULL AND timestamp >= ? AND timestamp <= ? AND COALESCE(status, 'ok') != 'error' ORDER BY id`,
    [event.connectionId, from, to]
  );
  const requests = rows.map((r) => ({ ...r, hit: r.promptTokens ? r.cachedTokens / r.promptTokens : null }));
  const cold = requests.filter((r) => r.hit != null && r.hit < COLD_HIT);
  const points = Math.round((event.to - event.from) * 100);
  const detail = cold.length
    ? `${cold.length} of ${requests.length} request${requests.length === 1 ? "" : "s"} had a cold cache (${cold.map((r) => `${tok(r.promptTokens)} in, ${Math.round(r.hit * 100)}% cached`).join("; ")}), usually after a fallback switched accounts.`
    : `${requests.length} request${requests.length === 1 ? "" : "s"}, ${tok(requests.reduce((s, r) => s + r.promptTokens, 0))} input in total.`;
  await addNotification({
    kind: "quota.spike",
    connectionId: event.connectionId,
    title: `${name}: ${event.window} quota jumped ${points} points`,
    body: `${pct(event.from)} → ${pct(event.to)} used. ${detail}`,
    data: { ...event, requests: requests.map(({ id, timestamp, model, promptTokens, cachedTokens, cacheWriteTokens, completionTokens }) => ({ id, timestamp, model, promptTokens, cachedTokens, cacheWriteTokens, completionTokens })), link: `/dashboard/usage?tab=details&account=${encodeURIComponent(event.connectionId)}&from=${event.since - SPIKE_LOOKBACK_MS}&to=${event.at + SPIKE_LOOKBACK_MS}` },
    // One per account and window per 10 min, so a burst does not flood the inbox.
    dedupeKey: `spike:${event.connectionId}:${event.window}:${Math.floor(event.at / SPIKE_BUCKET_MS)}`,
  });
}

// Last stored quota per account, so a reset during downtime is caught on the next response.
async function seed() {
  const db = await getAdapter();
  const rows = db.all(
    `SELECT h.provider, h.connectionId, h.timestamp, h.meta FROM usageHistory h
     JOIN (SELECT connectionId, MAX(id) AS id FROM usageHistory
           WHERE timestamp >= ? AND externalEventId IS NULL AND meta LIKE '%quotaAfter%' GROUP BY connectionId) last ON last.id = h.id`,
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
  onQuotaSpike((e) => { handleSpike(e).catch((err) => console.warn("[QuotaEvents] spike notify failed:", err.message)); });
  await seed().catch((err) => console.warn("[QuotaEvents] seed failed:", err.message));
}
