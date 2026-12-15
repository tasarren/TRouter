// Auto-use reset grants before they expire (opt-in per provider, default off).
// Fill: accounts whose grant expires within 24 h are preferred by reset-first (quotaSnapshot.wantsResetFill).
// Spend: once the cleared window is ≥ SPEND_USED, or SPEND_LEAD_MS before expiry with any use.
// Claude grants that only clear a model-scoped window (e.g. Fable) are never auto-used.
import "open-sse/index.js";

import crypto from "node:crypto";
import { getSettings, getProviderConnections } from "@/lib/localDb";
import { getClaudeUsage, consumeClaudeResetGrant } from "open-sse/services/usage/claude.js";
import { getCodexRateLimitResetCredits, consumeCodexRateLimitResetCredit } from "open-sse/services/usage/codex.js";
import { markOwnReset, recordQuotaUsage, getQuotaSnapshot, setResetFill } from "open-sse/services/quotaSnapshot.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { refreshAndUpdateCredentials } from "@/app/api/usage/[connectionId]/route.js";
import { addNotification } from "@/lib/db/repos/notificationsRepo.js";
import { acquireLease } from "@/lib/db/repos/leaseRepo.js";

export const AUTO_RESET = {
  spendUsed: 0.98,
  spendLeadMs: 15 * 60e3,
  tickMs: 5 * 60e3,
  // Claude windows that count as general quota; any other cleared key is model-scoped.
  claudeGeneral: new Set(["five_hour", "seven_day", "seven_day_overage_included"]),
};

const g = (globalThis.__trouterAutoResets ??= { interval: null, running: false, spent: new Map(), filled: new Set() });

/** Settings shape: settings.autoResets = { claude: bool, codex: bool, claudeModelScoped: bool }. */
const enabled = (settings, provider) => settings?.autoResets?.[provider] === true;

/** True when this grant may be auto-used: general windows only, unless the model-scoped opt-in is on. */
export function isAutoUsableClaudeGrant(grant, allowModelScoped = false) {
  if (!grant?.usableNow || grant.paused || grant.resetsLeft <= 0) return false;
  if (/fable/i.test(grant.label || "") || /fable/i.test(grant.id || "")) return allowModelScoped; // owner: Fable grants refill Fable only
  const scoped = (grant.clears || []).some((k) => !AUTO_RESET.claudeGeneral.has(k));
  return scoped ? allowModelScoped : grant.type == null || grant.type === "full";
}

/**
 * Decide whether to spend now. `used` = highest used fraction among the windows the grant
 * clears; `expiresAt` = grant expiry (ms). Pure, for tests.
 */
export function shouldSpend({ used, expiresAt, now = Date.now() }) {
  if (used == null) return false;
  if (used >= AUTO_RESET.spendUsed) return "limit";
  if (expiresAt && expiresAt - now <= AUTO_RESET.spendLeadMs && used > 0) return "expiry";
  return false;
}

const proxyOptionsFor = async (conn) => {
  const cfg = await resolveConnectionProxyConfig(conn.providerSpecificData);
  return {
    connectionProxyEnabled: cfg.connectionProxyEnabled === true,
    connectionProxyUrl: cfg.connectionProxyUrl || "",
    connectionNoProxy: cfg.connectionNoProxy || "",
    vercelRelayUrl: cfg.vercelRelayUrl || "",
    strictProxy: false,
  };
};

const CLAUDE_WINDOW = { five_hour: "5h", seven_day: "7d", seven_day_overage_included: "7d" };

async function notifySpend(conn, provider, what, reason, used, extra = "") {
  const name = conn.name || conn.email || conn.id.slice(0, 8);
  await addNotification({
    kind: "quota.auto_reset",
    connectionId: conn.id,
    title: `${name}: auto-used ${what}`,
    body: `${provider} window was ${Math.round(used * 100)}% used (${reason === "limit" ? "at limit" : "15 min before the reset expired"}).${extra}`,
    data: { provider, what, reason, used },
  }).catch(() => {});
}

async function claudeTick(conn, settings) {
  const proxyOptions = await proxyOptionsFor(conn);
  const { connection } = await refreshAndUpdateCredentials(conn, false, proxyOptions);
  const usage = await getClaudeUsage(connection.accessToken, proxyOptions);
  if (!usage?.quotas) return;
  recordQuotaUsage("claude", conn.id, usage);
  const cooldown = usage.resetCredits?.cooldownUntil ? Date.parse(usage.resetCredits.cooldownUntil) : 0;
  if (cooldown > Date.now()) return;
  const grants = (usage.resetCredits?.grants || [])
    .filter((gr) => isAutoUsableClaudeGrant(gr, settings.autoResets?.claudeModelScoped === true))
    .sort((a, b) => Date.parse(a.endsAt || "9999") - Date.parse(b.endsAt || "9999"));
  const grant = grants[0];
  if (!grant) { setResetFill(conn.id, null); return; }
  const expiresAt = grant.endsAt ? Date.parse(grant.endsAt) : null;
  setResetFill(conn.id, expiresAt);
  g.filled.add(conn.id);

  const snap = getQuotaSnapshot(conn.id)?.windows || {};
  const windows = [...new Set(grant.clears.map((k) => CLAUDE_WINDOW[k]).filter(Boolean))];
  const used = windows.length ? Math.max(...windows.map((w) => snap[w]?.used ?? 0)) : null;
  const reason = shouldSpend({ used, expiresAt });
  if (!reason) return;
  // One spend per account per cycle: the 7d reset time identifies the cycle.
  const cycle = `${conn.id}:${snap["7d"]?.resetAt || snap["5h"]?.resetAt || "na"}`;
  if (g.spent.has(cycle) || !(await acquireLease(`auto-reset:${cycle}`, 3600e3))) return;
  g.spent.set(cycle, Date.now());
  markOwnReset(conn.id);
  const result = await consumeClaudeResetGrant(connection.accessToken, grant.id, proxyOptions);
  console.log(`[AutoReset] claude:${conn.id} grant ${grant.id} (${reason}, ${Math.round(used * 100)}%): ${result.ok ? "spent" : `refused ${result.reason || result.status}`}`);
  if (result.ok) await notifySpend(conn, "Claude", `"${grant.label || grant.id}"`, reason, used, result.resetsLeft != null ? ` ${result.resetsLeft} left on this grant.` : "");
}

async function codexTick(conn) {
  const proxyOptions = await proxyOptionsFor(conn);
  const { connection } = await refreshAndUpdateCredentials(conn, false, proxyOptions);
  const credits = await getCodexRateLimitResetCredits(connection.accessToken, proxyOptions, connection.providerSpecificData);
  const soonest = (credits.credits || [])
    .filter((c) => c.status === "available" && c.expiresAt)
    .map((c) => Date.parse(c.expiresAt))
    .sort((a, b) => a - b)[0];
  if (!credits.availableCount || !soonest) { setResetFill(conn.id, null); return; }
  setResetFill(conn.id, soonest);
  g.filled.add(conn.id);

  // A Codex credit resets every window: judge by the fullest one.
  const snap = getQuotaSnapshot(conn.id)?.windows || {};
  const useds = Object.values(snap).map((w) => w.used).filter((u) => u != null);
  const used = useds.length ? Math.max(...useds) : null;
  const reason = shouldSpend({ used, expiresAt: soonest });
  if (!reason) return;
  const cycle = `${conn.id}:${snap["7d"]?.resetAt || snap["5h"]?.resetAt || "na"}`;
  if (g.spent.has(cycle) || !(await acquireLease(`auto-reset:${cycle}`, 3600e3))) return;
  g.spent.set(cycle, Date.now());
  markOwnReset(conn.id);
  const result = await consumeCodexRateLimitResetCredit(connection.accessToken, crypto.randomUUID(), proxyOptions);
  console.log(`[AutoReset] codex:${conn.id} (${reason}, ${Math.round(used * 100)}%): ${result.ok ? "spent" : `refused ${result.code || result.status}`}`);
  if (result.ok) await notifySpend(conn, "Codex", "a reset credit", reason, used, ` ${Math.max(0, credits.availableCount - 1)} credits left.`);
}

const TICKS = { claude: claudeTick, codex: codexTick };

export async function runAutoResetTick() {
  if (g.running) return;
  g.running = true;
  try {
    const settings = await getSettings();
    for (const [provider, tick] of Object.entries(TICKS)) {
      const conns = await getProviderConnections({ provider, isActive: true });
      if (!enabled(settings, provider)) {
        for (const c of conns) setResetFill(c.id, null);
        continue;
      }
      for (const conn of conns.filter((c) => c.authType === "oauth")) {
        // No retry loop: a failure waits for the next tick.
        await tick(conn, settings).catch((e) => console.warn(`[AutoReset] ${provider}:${conn.id}: ${e.message}`));
      }
    }
    const cutoff = Date.now() - 8 * 24 * 3600e3;
    for (const [k, t] of g.spent) if (t < cutoff) g.spent.delete(k);
  } finally {
    g.running = false;
  }
}

/** Start or stop the scheduler to match settings.autoResets. */
export function configureAutoResets(settings) {
  const on = enabled(settings, "claude") || enabled(settings, "codex");
  if (on && !g.interval) {
    console.log("[AutoReset] scheduler started");
    runAutoResetTick().catch(() => {});
    g.interval = setInterval(() => runAutoResetTick().catch(() => {}), AUTO_RESET.tickMs);
    g.interval.unref?.();
  } else if (!on && g.interval) {
    clearInterval(g.interval);
    g.interval = null;
    for (const id of g.filled) setResetFill(id, null);
    g.filled.clear();
    console.log("[AutoReset] scheduler stopped");
  }
}
