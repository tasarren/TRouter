import { createHash } from "node:crypto";
import { getQuotaSnapshot } from "open-sse/services/quotaSnapshot.js";
import { getAdapter } from "../driver.js";
import { parseJson } from "../helpers/jsonCol.js";
import { publishUsageRows, writeUsageRow } from "./usageRepo.js";
import { writeNotification } from "./notificationsRepo.js";

const PILOT_ENDS_AT = Date.UTC(2027, 0, 9);
const GOOGLE_PILOT = "google-ai-plan";
const HOUR_MS = 3600000;

export async function ingestExternalUsage(events, now = Date.now()) {
  const db = await getAdapter();
  const inserted = [];
  const byAccount = new Map();
  // Server-side guard against double counting: a model named like a TRouter combo was served by
  // TRouter (which already logged it), so it is never direct. ponytail: combo names only; "alias/model"
  // IDs are left to the plugin because direct OpenRouter IDs ("anthropic/…") look the same.
  const combos = new Set(db.all("SELECT name FROM combos").map((row) => row.name));
  const routed = (model) => combos.has(model);
  let skipped = 0;
  db.transaction(() => {
    for (const event of events) {
      if (routed(event.model)) { skipped++; continue; }
      const account = matchAccount(db, event);
      // Google AI Ultra pilot usage is Antigravity-account usage on a separate allowance: store it under
      // "antigravity" so charts, filters and the account group it with the account; meta.channel keeps it apart.
      const pilot = event.provider === GOOGLE_PILOT;
      const entry = {
        timestamp: new Date(event.at).toISOString(), provider: pilot ? "antigravity" : event.provider, model: event.model,
        connectionId: account?.id, status: event.status, latency: { total: event.durationMs },
        tokens: {
          prompt_tokens: event.input, completion_tokens: event.output, cached_tokens: event.cached,
          cache_creation_input_tokens: event.cacheWrite, reasoning_tokens: event.reasoning,
        },
        // Never set quotaAfter: TRouter seeds its live routing/reset state from that field.
        meta: { source: "opencode", harness: "opencode", ...(pilot ? { channel: GOOGLE_PILOT } : {}), externalQuota: event.quota, externalLimit: event.limit },
      };
      const id = createHash("sha256").update(event.id).digest("hex");
      if (!writeUsageRow(db, entry, id)) continue;
      inserted.push(entry);
      // The pilot can only be used directly (its own quota), so it is not "outside TRouter" misuse.
      if (!account || pilot) continue;
      const group = byAccount.get(account.id) ?? { account, count: 0, tokens: 0, from: event.at, to: event.at };
      group.count++;
      group.tokens += event.input + event.output;
      group.from = Math.min(group.from, event.at);
      group.to = Math.max(group.to, event.at);
      byAccount.set(account.id, group);
    }
    for (const { account, count, tokens, from, to } of byAccount.values()) {
      writeNotification(db, {
        kind: "usage.outside_trouter", connectionId: account.id,
        title: `${account.name || account.id} was used directly from OpenCode`,
        body: `${count} ${count === 1 ? "request" : "requests"}, ${tokens} tokens, not via TRouter.`,
        data: { link: `/dashboard/usage?source=opencode&tab=details&account=${encodeURIComponent(account.id)}&from=${from - 1}&to=${to + 1}` },
        dedupeKey: `usage.outside_trouter:opencode:${account.id}:${Math.floor(now / HOUR_MS)}`,
      });
    }
  });
  publishUsageRows(inserted);
  return { accepted: inserted.length, duplicates: events.length - inserted.length - skipped, ...(skipped ? { routed: skipped } : {}) };
}

const emailHash = (email) => createHash("sha256").update(String(email).trim().toLowerCase()).digest("hex");

function matchAccount(db, { provider, accountId }) {
  if (!accountId) return null;
  // Google AI Ultra pilot: the plugin sends sha256(lowercased sign-in email); match the Antigravity
  // account with the same Google email. Its pilot allowance shows as a separate line on that card.
  if (provider === GOOGLE_PILOT) {
    if (!/^[0-9a-f]{64}$/.test(accountId)) return null;
    const rows = db.all(`SELECT id, name, email FROM providerConnections WHERE provider = 'antigravity' AND email IS NOT NULL`)
      .filter((row) => emailHash(row.email) === accountId);
    return rows.length === 1 ? { id: rows[0].id, name: rows[0].name } : null;
  }
  if (provider !== "codex") return null;
  // Project only ID and name; do not load, inspect, or decode stored credentials.
  const rows = db.all(
    `SELECT id, name FROM providerConnections WHERE provider = 'codex'
     AND json_extract(CASE WHEN json_valid(data) THEN data END, '$.providerSpecificData.chatgptAccountId') = ? LIMIT 2`,
    [accountId],
  );
  return rows.length === 1 ? rows[0] : null;
}

const GOOGLE_REPORTS = `externalEventId IS NOT NULL AND json_extract(meta, '$.channel') = '${GOOGLE_PILOT}'`;

function googleSummary(db, now) {
  const date = new Date(now);
  const monthStart = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).toISOString();
  const to = date.toISOString();
  const models = db.all(
    `SELECT model, SUM(promptTokens) AS input, SUM(completionTokens) AS output FROM usageHistory
     WHERE ${GOOGLE_REPORTS} AND timestamp BETWEEN ? AND ? GROUP BY model ORDER BY model`,
    [monthStart, to],
  );
  const latest = db.get(
    `SELECT meta FROM usageHistory WHERE ${GOOGLE_REPORTS} AND timestamp BETWEEN ? AND ?
     AND json_type(meta, '$.externalLimit') = 'object' ORDER BY timestamp DESC, id DESC LIMIT 1`,
    [monthStart, to],
  );
  const limit = parseJson(latest?.meta, {})?.externalLimit;
  const owner = db.get(`SELECT connectionId FROM usageHistory WHERE ${GOOGLE_REPORTS} AND connectionId IS NOT NULL ORDER BY id DESC LIMIT 1`);
  return {
    ...(owner ? { connectionId: owner.connectionId } : {}),
    input: models.reduce((sum, m) => sum + m.input, 0), output: models.reduce((sum, m) => sum + m.output, 0),
    models, ...(limit && (!limit.resetAt || limit.resetAt > now) ? { limit } : {}), pilotEndsAt: PILOT_ENDS_AT,
  };
}

export async function getExternalGoogleSummary(now = Date.now()) {
  return { google: googleSummary(await getAdapter(), now) };
}

export async function getExternalQuotaSummary(now = Date.now()) {
  const db = await getAdapter();
  const accounts = [];
  for (const row of db.all("SELECT id, name, provider FROM providerConnections WHERE provider IN ('codex', 'claude') AND isActive = 1 ORDER BY name, id")) {
    const live = getQuotaSnapshot(row.id, now);
    const windows = new Map();
    for (const [window, quota] of Object.entries(live?.windows || {})) {
      if (Number.isFinite(quota.used) && Number.isFinite(quota.resetAt)) {
        windows.set(window, { window, ...quota, at: live.at });
      }
    }
    // Advisory readings appear only here and on request rows. Never seed the live snapshot.
    const observations = row.provider === "codex" ? db.all(
      `SELECT h.timestamp, json_extract(q.value, '$.window') AS window,
         json_extract(q.value, '$.used') AS used, json_extract(q.value, '$.resetAt') AS resetAt
       FROM usageHistory h, json_each(h.meta, '$.externalQuota') q
       WHERE h.connectionId = ? AND h.externalEventId IS NOT NULL AND h.timestamp <= ?
       ORDER BY h.timestamp DESC, h.id DESC`,
      [row.id, new Date(now).toISOString()],
    ) : [];
    const seen = new Set();
    for (const { timestamp, window, used, resetAt } of observations) {
      if (seen.has(window)) continue;
      seen.add(window);
      const at = Date.parse(timestamp);
      if (resetAt > now && at > (windows.get(window)?.at ?? 0)) windows.set(window, { window, used, resetAt, at });
    }
    if (!windows.size) continue;
    const latest = [...windows.values()];
    accounts.push({
      ...row, name: row.name || row.id, at: Math.max(...latest.map((w) => w.at)),
      windows: latest.map(({ at: _at, ...window }) => window).sort((a, b) => a.window.localeCompare(b.window)),
    });
  }
  return { accounts, google: googleSummary(db, now) };
}
