import { EventEmitter } from "events";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { getMeta, setMeta } from "../helpers/metaStore.js";
import { RESET_TO_MAX, RESET_EARLY_MS } from "open-sse/services/quotaSnapshot.js";

function maskApiKey(key) {
  if (!key || typeof key !== "string") return null;
  const trimmed = key.trim();
  if (trimmed.length <= 12) return trimmed.charAt(0) + "***";
  // Keep the tail: keys sharing a machine-id prefix (team keys) must not collide.
  return trimmed.slice(0, 8) + "***" + trimmed.slice(-4);
}

const PENDING_TIMEOUT_MS = 60 * 1000;
const RING_CAP = 50;
const CONN_CACHE_TTL_MS = 30 * 1000;
const HOUR_MS = 3600000;
const DAY_MS = 86400000;
const PERIOD_MS = { "24h": DAY_MS, "48h": 2 * DAY_MS, "72h": 3 * DAY_MS, "7d": 7 * DAY_MS, "14d": 14 * DAY_MS, "30d": 30 * DAY_MS, "60d": 60 * DAY_MS };
// Presets read from the daily rollups; shorter ones and custom ranges read raw history.
const DAILY_PERIOD_DAYS = { "7d": 7, "14d": 14, "30d": 30, "60d": 60, all: null };
export const USAGE_PERIODS = ["today", "24h", "48h", "72h", "7d", "14d", "30d", "60d", "all"];

// In-memory state shared across Next.js modules
if (!global._pendingRequests) global._pendingRequests = { byModel: {}, byAccount: {} };
if (!global._lastErrorProvider) global._lastErrorProvider = { provider: "", ts: 0 };
if (!global._statsEmitter) {
  global._statsEmitter = new EventEmitter();
  global._statsEmitter.setMaxListeners(50);
}
if (!global._pendingTimers) global._pendingTimers = {};
if (!global._recentRing) global._recentRing = { items: [], initialized: false };
if (!global._connectionMapCache) global._connectionMapCache = { map: {}, ts: 0 };
if (!global._statsEmitTimers) global._statsEmitTimers = { pending: null, update: null };

const pendingRequests = global._pendingRequests;
const lastErrorProvider = global._lastErrorProvider;
const pendingTimers = global._pendingTimers;
const recentRing = global._recentRing;
const connCache = global._connectionMapCache;
const statsEmitTimers = global._statsEmitTimers;

export const statsEmitter = global._statsEmitter;

function scheduleStatsEvent(event, delayMs = 150) {
  const key = event === "update" ? "update" : "pending";
  if (statsEmitTimers[key]) return;
  statsEmitTimers[key] = setTimeout(() => {
    statsEmitTimers[key] = null;
    statsEmitter.emit(event);
  }, delayMs);
  statsEmitTimers[key]?.unref?.();
}

function getLocalDateKey(timestamp) {
  const d = timestamp ? new Date(timestamp) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addToCounter(target, key, values) {
  if (!target[key]) target[key] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
  target[key].requests += values.requests || 1;
  target[key].promptTokens += values.promptTokens || 0;
  target[key].completionTokens += values.completionTokens || 0;
  target[key].cachedTokens += values.cachedTokens || 0;
  target[key].cost += values.cost || 0;
  if (values.meta) Object.assign(target[key], values.meta);
}

function aggregateEntryToDay(day, entry) {
  const promptTokens = entry.tokens?.prompt_tokens || entry.tokens?.input_tokens || 0;
  const completionTokens = entry.tokens?.completion_tokens || entry.tokens?.output_tokens || 0;
  const cachedTokens = entry.tokens?.cached_tokens || entry.tokens?.cache_read_input_tokens || 0;
  const cost = entry.cost || 0;
  const vals = { promptTokens, completionTokens, cachedTokens, cost };

  day.requests = (day.requests || 0) + 1;
  day.promptTokens = (day.promptTokens || 0) + promptTokens;
  day.completionTokens = (day.completionTokens || 0) + completionTokens;
  day.cachedTokens = (day.cachedTokens || 0) + cachedTokens;
  day.cost = (day.cost || 0) + cost;

  day.byProvider ||= {};
  day.byModel ||= {};
  day.byAccount ||= {};
  day.byApiKey ||= {};
  day.byEndpoint ||= {};

  if (entry.provider) addToCounter(day.byProvider, entry.provider, vals);

  const modelKey = entry.provider ? `${entry.model}|${entry.provider}` : entry.model;
  addToCounter(day.byModel, modelKey, { ...vals, meta: { rawModel: entry.model, provider: entry.provider } });

  if (entry.connectionId) {
    addToCounter(day.byAccount, entry.connectionId, { ...vals, meta: { rawModel: entry.model, provider: entry.provider } });
  }

  const apiKeyVal = entry.apiKey && typeof entry.apiKey === "string" ? entry.apiKey : "local-no-key";
  const akModelKey = `${apiKeyVal}|${entry.model}|${entry.provider || "unknown"}`;
  addToCounter(day.byApiKey, akModelKey, { ...vals, meta: { rawModel: entry.model, provider: entry.provider, apiKey: entry.apiKey || null } });

  const endpoint = entry.endpoint || "Unknown";
  const epKey = `${endpoint}|${entry.model}|${entry.provider || "unknown"}`;
  addToCounter(day.byEndpoint, epKey, { ...vals, meta: { endpoint, rawModel: entry.model, provider: entry.provider } });
}

function pushToRing(entry) {
  recentRing.items.push(entry);
  if (recentRing.items.length > RING_CAP) {
    recentRing.items = recentRing.items.slice(-RING_CAP);
  }
}

async function getConnectionMapCached() {
  if (Date.now() - connCache.ts < CONN_CACHE_TTL_MS) return connCache.map;
  try {
    const { getProviderConnections } = await import("./connectionsRepo.js");
    const all = await getProviderConnections();
    const map = {};
    for (const c of all) map[c.id] = c.name || c.email || c.id;
    connCache.map = map;
    connCache.ts = Date.now();
  } catch {}
  return connCache.map;
}

// One shape for the Recent Requests panel (ring + DB): newest first, deduped, with cache I/O.
function toRecentRequests(items, provider, connectionId) {
  const seen = new Set();
  return items
    .filter((e) => (!provider || e.provider === provider) && (!connectionId || e.connectionId === connectionId))
    .map((e) => {
      const t = (typeof e.tokens === "string" ? parseJson(e.tokens, {}) : e.tokens) || {};
      return {
        timestamp: e.timestamp, model: e.model, provider: e.provider || "",
        promptTokens: t.prompt_tokens || t.input_tokens || 0,
        completionTokens: t.completion_tokens || t.output_tokens || 0,
        cachedTokens: t.cached_tokens || t.cache_read_input_tokens || 0,
        cacheWriteTokens: t.cache_creation_input_tokens || 0,
        status: e.status || "ok",
      };
    })
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .filter((e) => {
      if (e.promptTokens === 0 && e.completionTokens === 0) return false;
      const minute = e.timestamp ? e.timestamp.slice(0, 16) : "";
      const key = `${e.model}|${e.provider}|${e.promptTokens}|${e.completionTokens}|${minute}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);
}

function collectActiveRequests(connectionMap, provider, accountFilter) {
  const active = [];
  for (const [connectionId, models] of Object.entries(pendingRequests.byAccount)) {
    if (accountFilter && connectionId !== accountFilter) continue;
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap[connectionId] || `Account ${connectionId.slice(0, 8)}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        const entry = {
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName, count,
        };
        if (!provider || entry.provider === provider) active.push(entry);
      }
    }
  }
  return active;
}

async function ensureRingInitialized() {
  if (recentRing.initialized) return;
  recentRing.initialized = true;
  try {
    const db = await getAdapter();
    const rows = db.all(`SELECT timestamp, provider, model, connectionId, apiKey, endpoint, cost, status, tokens FROM usageHistory WHERE 1=1${OK_ROWS} ORDER BY id DESC LIMIT ?`, [RING_CAP]);
    recentRing.items = rows.reverse().map((r) => ({
      timestamp: r.timestamp, provider: r.provider, model: r.model, connectionId: r.connectionId,
      apiKey: r.apiKey, endpoint: r.endpoint, cost: r.cost, status: r.status,
      tokens: parseJson(r.tokens, {}),
    }));
  } catch {}
}

async function calculateCost(provider, model, tokens) {
  if (!tokens || !provider || !model) return 0;
  try {
    const { getPricingForModel } = await import("./pricingRepo.js");
    const pricing = await getPricingForModel(provider, model);
    if (!pricing) return 0;

    // Delegate the actual math to the single source of truth (avoids the two
    // copies drifting apart — see open-sse/providers/pricing.js for the
    // cache-inclusive prompt_tokens convention this assumes).
    const { calculateCostFromTokens } = await import("open-sse/providers/pricing.js");
    return calculateCostFromTokens(tokens, pricing);
  } catch (e) {
    console.error("Error calculating cost:", e);
    return 0;
  }
}

export function trackPendingRequest(model, provider, connectionId, started, error = false) {
  const modelKey = provider ? `${model} (${provider})` : model;
  const timerKey = `${connectionId}|${modelKey}`;

  if (!pendingRequests.byModel[modelKey]) pendingRequests.byModel[modelKey] = 0;
  pendingRequests.byModel[modelKey] = Math.max(0, pendingRequests.byModel[modelKey] + (started ? 1 : -1));
  if (pendingRequests.byModel[modelKey] === 0) delete pendingRequests.byModel[modelKey];

  if (connectionId) {
    if (!pendingRequests.byAccount[connectionId]) pendingRequests.byAccount[connectionId] = {};
    if (!pendingRequests.byAccount[connectionId][modelKey]) pendingRequests.byAccount[connectionId][modelKey] = 0;
    pendingRequests.byAccount[connectionId][modelKey] = Math.max(0, pendingRequests.byAccount[connectionId][modelKey] + (started ? 1 : -1));
    if (pendingRequests.byAccount[connectionId][modelKey] === 0) {
      delete pendingRequests.byAccount[connectionId][modelKey];
      if (Object.keys(pendingRequests.byAccount[connectionId]).length === 0) {
        delete pendingRequests.byAccount[connectionId];
      }
    }
  }

  if (started) {
    clearTimeout(pendingTimers[timerKey]);
    pendingTimers[timerKey] = setTimeout(() => {
      delete pendingTimers[timerKey];
      if (pendingRequests.byModel[modelKey] > 0) pendingRequests.byModel[modelKey] = 0;
      if (connectionId && pendingRequests.byAccount[connectionId]?.[modelKey] > 0) {
        pendingRequests.byAccount[connectionId][modelKey] = 0;
      }
      scheduleStatsEvent("pending");
    }, PENDING_TIMEOUT_MS);
  } else {
    clearTimeout(pendingTimers[timerKey]);
    delete pendingTimers[timerKey];
  }

  if (!started && error && provider) {
    lastErrorProvider.provider = provider.toLowerCase();
    lastErrorProvider.ts = Date.now();
  }

  // [PENDING] console line removed; lifecycle is visible via "▶" and "📊 done" lines
  scheduleStatsEvent("pending");
}

export async function getActiveRequests(provider = "", connectionId = "") {
  const activeRequests = collectActiveRequests(await getConnectionMapCached(), provider, connectionId);
  await ensureRingInitialized();
  const recentRequests = toRecentRequests(recentRing.items, provider, connectionId);

  const errorProvider = (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : "";
  return { activeRequests, recentRequests, errorProvider, serverNow: Date.now() };
}

// Caller owns the transaction so an external batch can commit history and its notification together.
export function writeUsageRow(db, entry, externalEventId = null) {
  const tokens = entry.tokens || {};
  const promptTokens = tokens.prompt_tokens || tokens.input_tokens || 0;
  const completionTokens = tokens.completion_tokens || tokens.output_tokens || 0;
  const failed = entry.status === "error";
  if (!externalEventId && !failed) {
    const existing = db.get(
      `SELECT id, endpoint FROM usageHistory
       WHERE externalEventId IS NULL AND timestamp = ?
         AND COALESCE(provider, '') = COALESCE(?, '')
         AND COALESCE(model, '') = COALESCE(?, '')
         AND COALESCE(connectionId, '') = COALESCE(?, '')
         AND COALESCE(apiKey, '') = COALESCE(?, '')
         AND promptTokens = ?
         AND completionTokens = ?
       ORDER BY id DESC LIMIT 1`,
      [
        entry.timestamp, entry.provider || null, entry.model || null,
        entry.connectionId || null, entry.apiKey || null,
        promptTokens, completionTokens,
      ]
    );

    if (existing) {
      if (!existing.endpoint && entry.endpoint) {
        db.run(`UPDATE usageHistory SET endpoint = ? WHERE id = ?`, [entry.endpoint, existing.id]);
      }
      return false;
    }
  }

  const latencyMs = Number.isFinite(entry.latency?.total) ? Math.round(entry.latency.total) : null;
  const ttftMs = Number.isFinite(entry.latency?.ttft) ? Math.round(entry.latency.ttft) : null;
  const { changes } = db.run(
    `INSERT INTO usageHistory(timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta, cachedTokens, cacheWriteTokens, reasoningTokens, ttftMs, latencyMs, statusCode, externalEventId) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(externalEventId) DO NOTHING`,
    [
      entry.timestamp, entry.provider || null, entry.model || null,
      entry.connectionId || null, entry.apiKey || null, entry.endpoint || null,
      promptTokens, completionTokens, entry.cost || 0, entry.status || "ok",
      stringifyJson(tokens), stringifyJson(entry.meta || {}),
      tokens.cached_tokens || tokens.cache_read_input_tokens || 0,
      tokens.cache_creation_input_tokens || 0,
      tokens.reasoning_tokens || 0,
      ttftMs, latencyMs, entry.statusCode ?? (failed || externalEventId ? null : 200), externalEventId,
    ]
  );
  if (!changes) return false;
  if (failed) return true;

  const dateKey = getLocalDateKey(entry.timestamp);
  const row = db.get(`SELECT data FROM usageDaily WHERE dateKey = ?`, [dateKey]);
  const day = row ? parseJson(row.data, {}) : {
    requests: 0, promptTokens: 0, completionTokens: 0, cost: 0,
    byProvider: {}, byModel: {}, byAccount: {}, byApiKey: {}, byEndpoint: {},
  };
  aggregateEntryToDay(day, entry);
  db.run(`INSERT INTO usageDaily(dateKey, data) VALUES(?, ?) ON CONFLICT(dateKey) DO UPDATE SET data = excluded.data`, [dateKey, stringifyJson(day)]);

  // Atomic counter increment in same transaction
  const cur = db.get(`SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'`);
  const next = (cur ? parseInt(cur.value, 10) : 0) + 1;
  db.run(`INSERT INTO _meta(key, value) VALUES('totalRequestsLifetime', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [String(next)]);
  return true;
}

export function publishUsageRows(entries) {
  if (!entries.length) return;
  for (const entry of entries) if (entry.status !== "error") pushToRing(entry);
  scheduleStatsEvent("update", 250);
}

export async function saveRequestUsage(entry) {
  try {
    const db = await getAdapter();
    if (!entry.timestamp) entry.timestamp = new Date().toISOString();
    entry.cost = await calculateCost(entry.provider, entry.model, entry.tokens);
    if (db.transaction(() => writeUsageRow(db, entry))) publishUsageRows([entry]);
  } catch (e) {
    console.error("Failed to save usage stats:", e);
  }
}

export async function getUsageHistory(filter = {}) {
  const db = await getAdapter();
  const conds = [];
  const params = [];

  if (filter.provider) { conds.push("provider = ?"); params.push(filter.provider); }
  if (filter.model) { conds.push("model = ?"); params.push(filter.model); }
  if (filter.startDate) { conds.push("timestamp >= ?"); params.push(new Date(filter.startDate).toISOString()); }
  if (filter.endDate) { conds.push("timestamp <= ?"); params.push(new Date(filter.endDate).toISOString()); }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = db.all(`SELECT timestamp, provider, model, connectionId, apiKey, endpoint, cost, status, tokens FROM usageHistory ${where} ORDER BY id ASC`, params);

  return rows.map((r) => ({
    timestamp: r.timestamp, provider: r.provider, model: r.model,
    connectionId: r.connectionId, apiKeyMasked: maskApiKey(r.apiKey), endpoint: r.endpoint,
    cost: r.cost, status: r.status, tokens: parseJson(r.tokens, {}),
  }));
}

function loadDaysInRange(adapter, maxDays) {
  if (maxDays == null) {
    return adapter.all(`SELECT dateKey, data FROM usageDaily ORDER BY dateKey ASC`);
  }
  const today = new Date();
  const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate() - maxDays + 1);
  const cutoffKey = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, "0")}-${String(cutoff.getDate()).padStart(2, "0")}`;
  return adapter.all(`SELECT dateKey, data FROM usageDaily WHERE dateKey >= ? ORDER BY dateKey ASC`, [cutoffKey]);
}

// Optional provider/account filter, appended to usageHistory queries.
// Failed-request rows (status "error") are excluded: they carry no tokens or cost.
const OK_ROWS = " AND COALESCE(status, 'ok') != 'error'";
function historyFilter(provider, connectionId) {
  const conds = [OK_ROWS];
  const args = [];
  if (provider) { conds.push(" AND provider = ?"); args.push(provider); }
  if (connectionId) { conds.push(" AND connectionId = ?"); args.push(connectionId); }
  return { pWhere: conds.join(""), pArgs: args };
}

// Daily rollups carry no per-account split, so an account filter rebuilds the
// days from raw history (usageHistory is never pruned).
function loadDays(db, maxDays, connectionId) {
  if (!connectionId) return loadDaysInRange(db, maxDays);
  const today = new Date();
  const cutoff = maxDays == null ? "" : new Date(today.getFullYear(), today.getMonth(), today.getDate() - maxDays + 1).toISOString();
  const rows = db.all(
    `SELECT timestamp, provider, model, connectionId, apiKey, endpoint, cost, tokens FROM usageHistory WHERE connectionId = ? AND timestamp >= ?${OK_ROWS}`,
    [connectionId, cutoff]
  );
  const days = {};
  for (const r of rows) aggregateEntryToDay((days[getLocalDateKey(r.timestamp)] ||= {}), { ...r, tokens: parseJson(r.tokens, {}) });
  return Object.keys(days).sort().map((dateKey) => ({ dateKey, data: days[dateKey] }));
}

export async function getUsageStats(period = "all", { provider = "", connectionId = "", from = null, to = null } = {}) {
  const db = await getAdapter();
  const { pWhere, pArgs } = historyFilter(provider, connectionId);

  const [{ getProviderConnections }, { getApiKeys }, { getProviderNodes }] = await Promise.all([
    import("./connectionsRepo.js"),
    import("./apiKeysRepo.js"),
    import("./nodesRepo.js"),
  ]);

  let allConnections = [];
  try { allConnections = await getProviderConnections(); } catch {}
  const connectionMap = {};
  for (const c of allConnections) connectionMap[c.id] = c.name || c.email || c.id;

  const providerNodeNameMap = {};
  try {
    const nodes = await getProviderNodes();
    for (const n of nodes) if (n.id && n.name) providerNodeNameMap[n.id] = n.name;
  } catch {}

  let allApiKeys = [];
  try { allApiKeys = await getApiKeys(); } catch {}
  const apiKeyMap = {};
  for (const k of allApiKeys) {
    if (k.key) apiKeyMap[k.key.trim()] = { name: k.name, id: k.id, createdAt: k.createdAt };
  }

  // recentRequests from live history (last 100 entries enough for 20 deduped)
  const recentRows = db.all(`SELECT timestamp, provider, model, connectionId, tokens, status FROM usageHistory WHERE 1=1${pWhere} ORDER BY id DESC LIMIT 100`, pArgs);
  const recentRequests = toRecentRequests(recentRows);

  const stats = {
    totalRequests: 0,
    totalPromptTokens: 0, totalCompletionTokens: 0, totalCachedTokens: 0, totalCost: 0,
    byProvider: {}, byModel: {}, byAccount: {}, byApiKey: {}, byEndpoint: {},
    last10Minutes: [],
    pending: pendingRequests,
    activeRequests: [],
    recentRequests,
    serverNow: Date.now(),
    errorProvider: (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : "",
  };

  stats.activeRequests = collectActiveRequests(connectionMap, provider, connectionId);

  // last10Minutes — query 10min window
  const now = new Date();
  const currentMinuteStart = new Date(Math.floor(now.getTime() / 60000) * 60000);
  const tenMinutesAgo = new Date(currentMinuteStart.getTime() - 9 * 60 * 1000);
  const bucketMap = {};
  for (let i = 0; i < 10; i++) {
    const ts = currentMinuteStart.getTime() - (9 - i) * 60 * 1000;
    bucketMap[ts] = { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
    stats.last10Minutes.push(bucketMap[ts]);
  }
  const recent10 = db.all(
    `SELECT timestamp, promptTokens, completionTokens, cost FROM usageHistory WHERE timestamp >= ? AND timestamp <= ?${pWhere}`,
    [tenMinutesAgo.toISOString(), now.toISOString(), ...pArgs]
  );
  for (const r of recent10) {
    const tt = new Date(r.timestamp).getTime();
    const minuteStart = Math.floor(tt / 60000) * 60000;
    if (bucketMap[minuteStart]) {
      bucketMap[minuteStart].requests++;
      bucketMap[minuteStart].promptTokens += r.promptTokens || 0;
      bucketMap[minuteStart].completionTokens += r.completionTokens || 0;
      bucketMap[minuteStart].cost += r.cost || 0;
    }
  }

  const custom = from != null && to != null;
  const useDailySummary = !custom && period in DAILY_PERIOD_DAYS;

  if (useDailySummary) {
    const maxDays = DAILY_PERIOD_DAYS[period];
    const dayRows = loadDays(db, maxDays, connectionId);
    const providerFilter = provider;

    for (const dr of dayRows) {
      const dateKey = dr.dateKey;
      const day = parseJson(dr.data, {});
      const totals = provider ? (day.byProvider?.[provider] || {}) : day;
      stats.totalPromptTokens += totals.promptTokens || 0;
      stats.totalCompletionTokens += totals.completionTokens || 0;
      stats.totalCachedTokens += totals.cachedTokens || 0;
      stats.totalCost += totals.cost || 0;

      for (const [prov, p] of Object.entries(day.byProvider || {})) {
        if (provider && prov !== provider) continue;
        if (!stats.byProvider[prov]) stats.byProvider[prov] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
        stats.byProvider[prov].requests += p.requests || 0;
        stats.byProvider[prov].promptTokens += p.promptTokens || 0;
        stats.byProvider[prov].completionTokens += p.completionTokens || 0;
        stats.byProvider[prov].cachedTokens += p.cachedTokens || 0;
        stats.byProvider[prov].cost += p.cost || 0;
      }

      for (const [mk, m] of Object.entries(day.byModel || {})) {
        const rawModel = m.rawModel || mk.split("|")[0];
        const provider = m.provider || mk.split("|")[1] || "";
        if (providerFilter && provider !== providerFilter) continue;
        const statsKey = provider ? `${rawModel} (${provider})` : rawModel;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byModel[statsKey]) {
          stats.byModel[statsKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        stats.byModel[statsKey].requests += m.requests || 0;
        stats.byModel[statsKey].promptTokens += m.promptTokens || 0;
        stats.byModel[statsKey].completionTokens += m.completionTokens || 0;
        stats.byModel[statsKey].cachedTokens += m.cachedTokens || 0;
        stats.byModel[statsKey].cost += m.cost || 0;
        if (dateKey > (stats.byModel[statsKey].lastUsed || "")) stats.byModel[statsKey].lastUsed = dateKey;
      }

      for (const [connId, a] of Object.entries(day.byAccount || {})) {
        const accountName = connectionMap[connId] || `Account ${connId.slice(0, 8)}...`;
        const rawModel = a.rawModel || "";
        const provider = a.provider || "";
        if (providerFilter && provider !== providerFilter) continue;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const accountKey = `${rawModel} (${provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, connectionId: connId, accountName, lastUsed: dateKey };
        }
        stats.byAccount[accountKey].requests += a.requests || 0;
        stats.byAccount[accountKey].promptTokens += a.promptTokens || 0;
        stats.byAccount[accountKey].completionTokens += a.completionTokens || 0;
        stats.byAccount[accountKey].cachedTokens += a.cachedTokens || 0;
        stats.byAccount[accountKey].cost += a.cost || 0;
        if (dateKey > (stats.byAccount[accountKey].lastUsed || "")) stats.byAccount[accountKey].lastUsed = dateKey;
      }

      for (const [akKey, ak] of Object.entries(day.byApiKey || {})) {
        const rawModel = ak.rawModel || "";
        const provider = ak.provider || "";
        if (providerFilter && provider !== providerFilter) continue;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const apiKeyVal = ak.apiKey ? ak.apiKey.trim() : null;
        const keyInfo = apiKeyVal ? apiKeyMap[apiKeyVal] : null;
        const apiKeyMasked = maskApiKey(apiKeyVal);
        const keyName = keyInfo?.name || (apiKeyVal ? (apiKeyMasked || apiKeyVal.slice(0, 8) + "...") : "Local (No API Key)");
        const apiKeyKey = apiKeyMasked || "local-no-key";
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, apiKeyMasked, keyName, apiKeyKey, lastUsed: dateKey };
        }
        stats.byApiKey[akKey].requests += ak.requests || 0;
        stats.byApiKey[akKey].promptTokens += ak.promptTokens || 0;
        stats.byApiKey[akKey].completionTokens += ak.completionTokens || 0;
        stats.byApiKey[akKey].cachedTokens += ak.cachedTokens || 0;
        stats.byApiKey[akKey].cost += ak.cost || 0;
        if (dateKey > (stats.byApiKey[akKey].lastUsed || "")) stats.byApiKey[akKey].lastUsed = dateKey;
      }

      for (const [epKey, ep] of Object.entries(day.byEndpoint || {})) {
        const endpoint = ep.endpoint || epKey.split("|")[0] || "Unknown";
        const rawModel = ep.rawModel || "";
        const provider = ep.provider || "";
        if (providerFilter && provider !== providerFilter) continue;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byEndpoint[epKey]) {
          stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        stats.byEndpoint[epKey].requests += ep.requests || 0;
        stats.byEndpoint[epKey].promptTokens += ep.promptTokens || 0;
        stats.byEndpoint[epKey].completionTokens += ep.completionTokens || 0;
        stats.byEndpoint[epKey].cachedTokens += ep.cachedTokens || 0;
        stats.byEndpoint[epKey].cost += ep.cost || 0;
        if (dateKey > (stats.byEndpoint[epKey].lastUsed || "")) stats.byEndpoint[epKey].lastUsed = dateKey;
      }
    }

    // Overlay precise lastUsed timestamps from history.
    // ponytail: overlay scans only a recent window; entries older than that keep
    // day-level lastUsed from usageDaily. Upgrade to a materialized per-key
    // MAX(timestamp) table if exact old timestamps ever matter.
    const OVERLAY_WINDOW_MS = 2 * 86400000;
    const overlayCutoff = Math.max(
      maxDays ? Date.now() - maxDays * 86400000 : 0,
      Date.now() - OVERLAY_WINDOW_MS
    );
    const histRows = db.all(
      `SELECT timestamp, provider, model, connectionId, apiKey, endpoint FROM usageHistory WHERE timestamp >= ?${pWhere}`,
      [new Date(overlayCutoff).toISOString(), ...pArgs]
    );
    for (const e of histRows) {
      const ts = e.timestamp;
      const modelKey = e.provider ? `${e.model} (${e.provider})` : e.model;
      if (stats.byModel[modelKey] && new Date(ts) > new Date(stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = ts;

      if (e.connectionId) {
        const accountName = connectionMap[e.connectionId] || `Account ${e.connectionId.slice(0, 8)}...`;
        const accountKey = `${e.model} (${e.provider} - ${accountName})`;
        if (stats.byAccount[accountKey] && new Date(ts) > new Date(stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = ts;
      }

      const apiKeyKey = (e.apiKey && typeof e.apiKey === "string")
        ? `${e.apiKey}|${e.model}|${e.provider || "unknown"}`
        : "local-no-key";
      if (stats.byApiKey[apiKeyKey] && new Date(ts) > new Date(stats.byApiKey[apiKeyKey].lastUsed)) stats.byApiKey[apiKeyKey].lastUsed = ts;

      const endpoint = e.endpoint || "Unknown";
      const endpointKey = `${endpoint}|${e.model}|${e.provider || "unknown"}`;
      if (stats.byEndpoint[endpointKey] && new Date(ts) > new Date(stats.byEndpoint[endpointKey].lastUsed)) stats.byEndpoint[endpointKey].lastUsed = ts;
    }
  } else {
    // Short presets and custom ranges: live history.
    // ponytail: a long custom range scans every row in JS; move it to SQL GROUP BY if it gets slow.
    const range = custom ? { from, to } : resolveRange(period);
    const filtered = db.all(
      `SELECT timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cachedTokens, cost FROM usageHistory WHERE timestamp >= ? AND timestamp <= ?${pWhere}`,
      [new Date(range.from).toISOString(), new Date(range.to).toISOString(), ...pArgs]
    );

    for (const r of filtered) {
      const promptTokens = r.promptTokens || 0;
      const completionTokens = r.completionTokens || 0;
      const cachedTokens = r.cachedTokens || 0;
      const entryCost = r.cost || 0;
      const providerDisplayName = providerNodeNameMap[r.provider] || r.provider;

      stats.totalPromptTokens += promptTokens;
      stats.totalCompletionTokens += completionTokens;
      stats.totalCachedTokens += cachedTokens;
      stats.totalCost += entryCost;

      if (!stats.byProvider[r.provider]) stats.byProvider[r.provider] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
      stats.byProvider[r.provider].requests++;
      stats.byProvider[r.provider].promptTokens += promptTokens;
      stats.byProvider[r.provider].completionTokens += completionTokens;
      stats.byProvider[r.provider].cachedTokens += cachedTokens;
      stats.byProvider[r.provider].cost += entryCost;

      const modelKey = r.provider ? `${r.model} (${r.provider})` : r.model;
      if (!stats.byModel[modelKey]) {
        stats.byModel[modelKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      stats.byModel[modelKey].requests++;
      stats.byModel[modelKey].promptTokens += promptTokens;
      stats.byModel[modelKey].completionTokens += completionTokens;
      stats.byModel[modelKey].cachedTokens += cachedTokens;
      stats.byModel[modelKey].cost += entryCost;
      if (new Date(r.timestamp) > new Date(stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = r.timestamp;

      if (r.connectionId) {
        const accountName = connectionMap[r.connectionId] || `Account ${r.connectionId.slice(0, 8)}...`;
        const accountKey = `${r.model} (${r.provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, connectionId: r.connectionId, accountName, lastUsed: r.timestamp };
        }
        stats.byAccount[accountKey].requests++;
        stats.byAccount[accountKey].promptTokens += promptTokens;
        stats.byAccount[accountKey].completionTokens += completionTokens;
        stats.byAccount[accountKey].cachedTokens += cachedTokens;
        stats.byAccount[accountKey].cost += entryCost;
        if (new Date(r.timestamp) > new Date(stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = r.timestamp;
      }

      if (r.apiKey && typeof r.apiKey === "string") {
        const apiKeyVal = r.apiKey.trim();
        const keyInfo = apiKeyMap[apiKeyVal];
        const apiKeyMasked = maskApiKey(apiKeyVal);
        const keyName = keyInfo?.name || apiKeyMasked || r.apiKey.slice(0, 8) + "...";
        // Key by the FULL api key (same as the daily rollup + lastUsed overlay)
        // — masking here collided all keys sharing a prefix into one bucket.
        const akKey = `${r.apiKey}|${r.model}|${r.provider || "unknown"}`;
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked, keyName, apiKeyKey: apiKeyMasked, lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey[akKey];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens; ake.cost += entryCost;
        if (new Date(r.timestamp) > new Date(ake.lastUsed)) ake.lastUsed = r.timestamp;
      } else {
        if (!stats.byApiKey["local-no-key"]) {
          stats.byApiKey["local-no-key"] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked: null, keyName: "Local (No API Key)", apiKeyKey: "local-no-key", lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey["local-no-key"];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens; ake.cost += entryCost;
        if (new Date(r.timestamp) > new Date(ake.lastUsed)) ake.lastUsed = r.timestamp;
      }

      const endpoint = r.endpoint || "Unknown";
      const epKey = `${endpoint}|${r.model}|${r.provider || "unknown"}`;
      if (!stats.byEndpoint[epKey]) {
        stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      const epe = stats.byEndpoint[epKey];
      epe.requests++; epe.promptTokens += promptTokens; epe.completionTokens += completionTokens; epe.cachedTokens += cachedTokens; epe.cost += entryCost;
      if (new Date(r.timestamp) > new Date(epe.lastUsed)) epe.lastUsed = r.timestamp;
    }
  }

  stats.totalRequests = Object.values(stats.byProvider).reduce((sum, p) => sum + (p.requests || 0), 0);
  return stats;
}

// Time range of a preset in epoch ms. Day presets start at local midnight so their
// buckets line up with calendar days; "all" starts at the first recorded request.
export function resolveRange(period, db = null, now = Date.now()) {
  const startOfDay = (daysBack) => {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - daysBack);
    return d.getTime();
  };
  switch (period) {
    case "today": return { from: startOfDay(0), to: now };
    case "24h": case "48h": case "72h": return { from: now - PERIOD_MS[period], to: now };
    case "7d": case "14d": case "30d": case "60d": return { from: startOfDay(DAILY_PERIOD_DAYS[period] - 1), to: now };
    case "all": {
      const first = db?.get(`SELECT MIN(timestamp) AS ts FROM usageHistory`)?.ts;
      return { from: first ? startOfDay(Math.max(0, Math.floor((now - new Date(first).getTime()) / DAY_MS))) : startOfDay(0), to: now };
    }
    default: return null;
  }
}

export const SERIES_BUCKETS_MS = [1000, 5000, 10000, 30000, 60000, 300000, 900000, 1800000, HOUR_MS, 3 * HOUR_MS, 6 * HOUR_MS, 12 * HOUR_MS, DAY_MS];
const AUTO_BUCKET_TARGET = 240;
const MAX_BUCKETS = 5000;
export const SERIES_GROUPS = ["model", "provider", "account", "endpoint", "status", "inputBand"];

// Smallest step that keeps the bucket count under the target (auto) or the hard cap.
export function pickBucketMs(spanMs, requestedMs = null) {
  const limit = requestedMs ? MAX_BUCKETS : AUTO_BUCKET_TARGET;
  const floor = requestedMs || 0;
  return SERIES_BUCKETS_MS.find((ms) => ms >= floor && spanMs / ms <= limit) || DAY_MS;
}

function groupKeySql(groupBy) {
  switch (groupBy) {
    case "provider": return "COALESCE(provider, '')";
    case "account": return "COALESCE(connectionId, '')";
    case "endpoint": return "COALESCE(endpoint, 'Unknown')";
    case "status": return "CASE WHEN status = 'error' THEN CAST(COALESCE(statusCode, 'error') AS TEXT) ELSE 'ok' END";
    // Context size bands; 272k is where OpenAI API pricing doubles.
    case "inputBand": return "CASE WHEN promptTokens < 100000 THEN '1 <100k' WHEN promptTokens < 200000 THEN '2 100–200k' WHEN promptTokens < 272000 THEN '3 200–272k' ELSE '4 >272k' END";
    default: return "COALESCE(model, '') || '|' || COALESCE(provider, '')";
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

function latencyStats(lat, ttft) {
  lat.sort((a, b) => a - b);
  ttft.sort((a, b) => a - b);
  return {
    p50: percentile(lat, 50), p95: percentile(lat, 95), p99: percentile(lat, 99),
    ttftP50: percentile(ttft, 50), ttftP95: percentile(ttft, 95),
  };
}

const METRIC_KEYS = ["requests", "errors", "input", "cached", "cacheWrite", "output", "reasoning", "cost"];
const emptyMetrics = () => Object.fromEntries(METRIC_KEYS.map((k) => [k, 0]));
function addMetrics(target, row) {
  for (const k of METRIC_KEYS) target[k] += row[k] || 0;
}

/**
 * Time series of usage between `from` and `to` (epoch ms), one bucket per `bucketMs`
 * (auto when null). Each bucket carries request/error counts, token types, cost,
 * latency percentiles and a per-group split (`groupBy`). Also returns totals and a
 * per-group breakdown for the whole range. Failed requests count only as errors.
 */
// WHERE clause shared by the series and the request list.
function seriesFilter({ from, to, provider, connectionId, model, status, accountType, source }) {
  const conds = ["timestamp >= ?", "timestamp <= ?"];
  const args = [new Date(from).toISOString(), new Date(to).toISOString()];
  if (provider) { conds.push("provider = ?"); args.push(provider); }
  if (connectionId) { conds.push("connectionId = ?"); args.push(connectionId); }
  if (model) { conds.push("model = ?"); args.push(model); }
  if (source === "opencode") conds.push("externalEventId IS NOT NULL");
  if (source === "trouter") conds.push("externalEventId IS NULL");
  if (status === "error") conds.push("status = 'error'");
  if (status === "ok") conds.push("COALESCE(status, 'ok') != 'error'");
  if (accountType === "oauth" || accountType === "apikey") {
    conds.push("connectionId IN (SELECT id FROM providerConnections WHERE authType = ?)");
    args.push(accountType);
  }
  return { where: conds.join(" AND "), args };
}

export async function getUsageSeries({ from, to, bucketMs = null, provider = "", connectionId = "", model = "", status = "", accountType = "", source = "", groupBy = "model" }) {
  const db = await getAdapter();
  const step = pickBucketMs(to - from, bucketMs);
  const { where, args } = seriesFilter({ from, to, provider, connectionId, model, status, accountType, source });
  const bucketSql = `CAST((julianday(timestamp) - julianday(?)) * 86400000.0 / ? AS INTEGER)`;
  const bucketArgs = [new Date(from).toISOString(), step];
  const key = groupKeySql(groupBy);

  const rows = db.all(
    `SELECT ${bucketSql} AS b, ${key} AS k, COUNT(*) AS requests,
       SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors,
       SUM(promptTokens) AS input, SUM(cachedTokens) AS cached, SUM(cacheWriteTokens) AS cacheWrite,
       SUM(completionTokens) AS output, SUM(reasoningTokens) AS reasoning, SUM(cost) AS cost
     FROM usageHistory WHERE ${where} GROUP BY b, k`,
    [...bucketArgs, ...args]
  );
  // ponytail: latency rows load into JS for exact percentiles. Fine for days of data;
  // switch to sampled or pre-bucketed percentiles if ranges get very large.
  const latRows = db.all(
    `SELECT ${bucketSql} AS b, ${key} AS k, latencyMs, ttftMs FROM usageHistory WHERE ${where} AND latencyMs IS NOT NULL`,
    [...bucketArgs, ...args]
  );

  const count = Math.max(1, Math.ceil((to - from) / step));
  const buckets = Array.from({ length: count }, (_, i) => ({ t: from + i * step, ...emptyMetrics(), groups: {} }));
  const totals = emptyMetrics();
  const groups = {};
  for (const r of rows) {
    const bucket = buckets[Math.min(Math.max(r.b, 0), count - 1)];
    addMetrics(bucket, r);
    addMetrics(totals, r);
    addMetrics((groups[r.k] ||= emptyMetrics()), r);
    const g = (bucket.groups[r.k] ||= { requests: 0, tokens: 0, cost: 0 });
    g.requests += r.requests;
    g.tokens += (r.input || 0) + (r.output || 0);
    g.cost += r.cost || 0;
  }

  const lat = { all: [[], []], buckets: new Map(), groups: new Map() };
  const push = (map, id, r) => {
    if (!map.has(id)) map.set(id, [[], []]);
    const [l, t] = map.get(id);
    l.push(r.latencyMs);
    if (r.ttftMs != null) t.push(r.ttftMs);
  };
  for (const r of latRows) {
    lat.all[0].push(r.latencyMs);
    if (r.ttftMs != null) lat.all[1].push(r.ttftMs);
    push(lat.buckets, Math.min(Math.max(r.b, 0), count - 1), r);
    push(lat.groups, r.k, r);
  }
  buckets.forEach((b, i) => Object.assign(b, latencyStats(...(lat.buckets.get(i) || [[], []]))));

  // Filter options for the whole range. Providers ignore the active filters; models and accounts
  // follow the selected provider. Accounts list only connections that still exist.
  const facets = { providers: [], models: [], accounts: [] };
  const seen = { providers: new Set(), models: new Set(), accounts: new Set() };
  const live = new Set(db.all(`SELECT id FROM providerConnections`).map((r) => r.id));
  for (const r of db.all(`SELECT DISTINCT provider, model, connectionId FROM usageHistory WHERE timestamp >= ? AND timestamp <= ?`, args.slice(0, 2))) {
    const inProvider = !provider || r.provider === provider;
    for (const [k, v, keep] of [["providers", r.provider, true], ["models", r.model, inProvider], ["accounts", r.connectionId, inProvider && live.has(r.connectionId)]]) {
      if (v && keep && !seen[k].has(v)) { seen[k].add(v); facets[k].push(v); }
    }
  }
  for (const list of Object.values(facets)) list.sort();

  const quota = quotaSeries(db, { from, to, step, count, provider, connectionId, accountType, source });
  if (groupBy === "account") {
    for (const [acc, rise] of Object.entries(quota.riseByAccount)) if (groups[acc]) groups[acc].quota = rise;
  }

  return {
    from, to, bucketMs: step, groupBy, facets,
    quotaKeys: quota.keys, quotaEvents: quota.events,
    buckets: buckets.map((b, i) => ({ ...b, quota: quota.buckets[i] })),
    totals: { ...totals, ...latencyStats(...lat.all) },
    breakdown: Object.entries(groups)
      .map(([k, m]) => ({ key: k, ...m, ...latencyStats(...(lat.groups.get(k) || [[], []])) }))
      .sort((a, b) => b.requests - a.requests),
  };
}

// ── Request list (permanent, from usageHistory) ───────────────────────

/** "5h=0.24@1797175800;7d=0.25@..." -> { "5h": { used, resetAt(ms) } }. Empty on bad input. */
export function parseQuota(text) {
  const out = {};
  for (const part of String(text || "").split(";")) {
    const m = /^([\w]+)=([\d.]*)@(\d*)$/.exec(part);
    if (m && m[2] !== "") out[m[1]] = { used: Number(m[2]), resetAt: m[3] ? Number(m[3]) * 1000 : null };
  }
  return out;
}

const parseMeta = (meta) => { try { return JSON.parse(meta || "{}") || {}; } catch { return {}; } };

// Relative quota weight of each token type, used only to split a measured quota rise between
// the requests that caused it. ponytail: rough Anthropic price ratios (cache read 0.1x, cache
// write 1.25x, output 5x input). Replace with per-provider weights fitted from the nerf charts.
const QUOTA_WEIGHTS = { uncached: 1, cached: 0.1, cacheWrite: 1.25, output: 5 };
function quotaWeight(r) {
  const uncached = Math.max(0, (r.promptTokens || 0) - (r.cachedTokens || 0) - (r.cacheWriteTokens || 0));
  return uncached * QUOTA_WEIGHTS.uncached + (r.cachedTokens || 0) * QUOTA_WEIGHTS.cached
    + (r.cacheWriteTokens || 0) * QUOTA_WEIGHTS.cacheWrite + (r.completionTokens || 0) * QUOTA_WEIGHTS.output;
}

// Same window cycle: Codex reset-at jitters by a second or two between responses.
const sameWindow = (a, b) => a.resetAt === b.resetAt || (a.resetAt && b.resetAt && Math.abs(a.resetAt - b.resetAt) < 60_000);

// Quota rise per window across consecutive rows of one account (falls = resets, ignored).
export function quotaRise(rows) {
  const rise = {};
  let prev = null;
  for (const r of rows) {
    const m = parseMeta(r.meta);
    const before = parseQuota(m.quotaBefore);
    const after = parseQuota(m.quotaAfter);
    for (const [k, w] of Object.entries(after)) {
      const base = prev?.[k] ?? before[k];
      if (base && w.used > base.used && sameWindow(w, base)) rise[k] = (rise[k] || 0) + (w.used - base.used);
    }
    prev = after;
  }
  return rise;
}

const TOKEN_TYPES = ["uncached", "cached", "cacheWrite", "output"];
const tokenSplit = (r) => ({
  uncached: Math.max(0, (r.promptTokens || 0) - (r.cachedTokens || 0) - (r.cacheWriteTokens || 0)),
  cached: r.cachedTokens || 0,
  cacheWrite: r.cacheWriteTokens || 0,
  output: r.completionTokens || 0,
});

/**
 * Quota per account × window over the series buckets, from usageHistory.meta.
 * Per bucket: `levels[key]` (last used fraction), `rise[key]` and `stepTokens[key]` (tokens by type
 * since the previous quota step, credited to the bucket where the step happened), so
 * tokens per 1% = stepTokens / (rise × 100) without fake zeros. A drop starts a new cycle and is
 * an event: early when it happens before the stored reset time. key = "<connectionId>|<window>".
 */
export function quotaSeries(db, { from, to, step, count, provider = "", connectionId = "", accountType = "", source = "" }) {
  const { where, args } = seriesFilter({ from, to, provider, connectionId, status: "ok", accountType, source });
  const rows = db.all(
    `SELECT timestamp, connectionId, promptTokens, cachedTokens, cacheWriteTokens, completionTokens, meta
     FROM usageHistory WHERE ${where} AND externalEventId IS NULL AND connectionId IS NOT NULL AND meta LIKE '%quotaAfter%' ORDER BY connectionId, id`,
    args
  );
  const buckets = Array.from({ length: count }, () => ({ levels: {}, rise: {}, stepTokens: {} }));
  const keys = new Set();
  const events = [];
  const riseByAccount = {};
  let account = null;
  let prev = {};
  let pending = {}; // key -> tokens by type since the last step
  for (const r of rows) {
    if (r.connectionId !== account) { account = r.connectionId; prev = {}; pending = {}; }
    const t = Date.parse(r.timestamp);
    const i = Math.min(Math.max(Math.floor((t - from) / step), 0), count - 1);
    const meta = parseMeta(r.meta);
    const before = parseQuota(meta.quotaBefore);
    const tokens = tokenSplit(r);
    for (const [w, now] of Object.entries(parseQuota(meta.quotaAfter))) {
      const key = `${account}|${w}`;
      keys.add(key);
      const base = prev[w] ?? before[w];
      const acc = (pending[key] ||= Object.fromEntries(TOKEN_TYPES.map((k) => [k, 0])));
      for (const k of TOKEN_TYPES) acc[k] += tokens[k];
      if (base && !sameWindow(now, base) && now.used < base.used) {
        // Same rule as live detection (quotaSnapshot): near zero, well before schedule.
        const early = !!base.resetAt && now.used <= RESET_TO_MAX && base.used >= 0.1 && t <= base.resetAt - RESET_EARLY_MS;
        events.push({ t, key, account, window: w, from: base.used, to: now.used, early });
        pending[key] = Object.fromEntries(TOKEN_TYPES.map((k) => [k, 0]));
      } else if (base && sameWindow(now, base) && now.used > base.used) {
        const diff = now.used - base.used;
        const b = buckets[i];
        b.rise[key] = (b.rise[key] || 0) + diff;
        const st = (b.stepTokens[key] ||= Object.fromEntries(TOKEN_TYPES.map((k) => [k, 0])));
        for (const k of TOKEN_TYPES) st[k] += acc[k];
        pending[key] = Object.fromEntries(TOKEN_TYPES.map((k) => [k, 0]));
        const ra = (riseByAccount[account] ||= {});
        ra[w] = (ra[w] || 0) + diff;
      }
      buckets[i].levels[key] = now.used;
      prev[w] = now;
    }
  }
  return { buckets, keys: [...keys].sort(), events, riseByAccount };
}

const REQUEST_SORTS = { timestamp: "timestamp", input: "promptTokens", output: "completionTokens", cost: "cost", latency: "latencyMs" };
const HOUR_SPLIT_MS = HOUR_MS;

/**
 * Paginated requests from usageHistory with the series filters. Each row carries
 * `quotaAfter` (levels after it: the next row on the same account, since headers lag one
 * request) and `quotaUsed` (≈ share of the measured quota rise in its hour, by token weight).
 */
export async function getUsageRequests({ from, to, provider = "", connectionId = "", model = "", status = "", accountType = "", source = "", page = 1, pageSize = 20, sort = "timestamp", dir = "desc" }) {
  const db = await getAdapter();
  const { where, args } = seriesFilter({ from, to, provider, connectionId, model, status, accountType, source });
  const order = `${REQUEST_SORTS[sort] || "timestamp"} ${dir === "asc" ? "ASC" : "DESC"}, id DESC`;
  const total = db.get(`SELECT COUNT(*) AS c FROM usageHistory WHERE ${where}`, args)?.c || 0;
  const rows = db.all(
    `SELECT id, timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, cachedTokens, cacheWriteTokens,
       completionTokens, reasoningTokens, cost, status, statusCode, ttftMs, latencyMs, meta,
       CASE WHEN externalEventId IS NULL THEN 'trouter' ELSE 'opencode' END AS source
     FROM usageHistory WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...args, pageSize, (page - 1) * pageSize]
  );

  const hourCache = new Map();
  const hourRows = (conn, ts) => {
    const start = Math.floor(Date.parse(ts) / HOUR_SPLIT_MS) * HOUR_SPLIT_MS;
    const key = `${conn}|${start}`;
    if (!hourCache.has(key)) {
      const list = db.all(
        `SELECT id, promptTokens, cachedTokens, cacheWriteTokens, completionTokens, meta FROM usageHistory
         WHERE connectionId = ? AND timestamp >= ? AND timestamp < ? AND COALESCE(status, 'ok') != 'error' AND externalEventId IS NULL ORDER BY id`,
        [conn, new Date(start).toISOString(), new Date(start + HOUR_SPLIT_MS).toISOString()]
      );
      const weight = list.reduce((s, r) => s + quotaWeight(r), 0);
      hourCache.set(key, { rise: quotaRise(list), weight });
    }
    return hourCache.get(key);
  };

  const items = rows.map((r) => {
    const meta = parseMeta(r.meta);
    const { meta: _drop, ...row } = r;
    if (row.source === "opencode") {
      const quota = meta.externalQuota;
      const quotaAfter = quota?.length ? Object.fromEntries(quota.map(({ window, used, resetAt }) => [window, { used, resetAt }])) : null;
      return { ...row, quotaAfter, quotaUsed: null };
    }
    if (!r.connectionId || !meta.quotaAfter) return { ...row, quotaAfter: null, quotaUsed: null };
    const next = db.get(
      `SELECT meta FROM usageHistory WHERE connectionId = ? AND id > ? AND externalEventId IS NULL AND meta LIKE '%quotaAfter%' ORDER BY id LIMIT 1`,
      [r.connectionId, r.id]
    );
    const quotaAfter = parseQuota(next ? parseMeta(next.meta).quotaAfter : meta.quotaAfter);
    let quotaUsed = null;
    if (r.status !== "error") {
      const hour = hourRows(r.connectionId, r.timestamp);
      const share = hour.weight > 0 ? quotaWeight(r) / hour.weight : 0;
      quotaUsed = Object.fromEntries(Object.keys(quotaAfter).map((k) => [k, (hour.rise[k] || 0) * share]));
    }
    return { ...row, quotaAfter, quotaUsed, quotaPending: !next };
  });

  return { items, total, page, pageSize };
}

function formatLogDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// No-op: request log is now derived from usageHistory table on read.
export async function appendRequestLog() {}

export async function getRecentLogs(limit = 200) {
  try {
    const db = await getAdapter();
    const rows = db.all(
      `SELECT timestamp, provider, model, connectionId, promptTokens, completionTokens, status, tokens FROM usageHistory ORDER BY id DESC LIMIT ?`,
      [limit],
    );
    if (!rows.length) return [];

    const connMap = {};
    try {
      const { getProviderConnections } = await import("./connectionsRepo.js");
      const connections = await getProviderConnections();
      for (const c of connections) connMap[c.id] = c.name || c.email || "";
    } catch {}

    return rows.map((r) => {
      const ts = formatLogDate(new Date(r.timestamp));
      const p = r.provider?.toUpperCase() || "-";
      const m = r.model || "-";
      const account = connMap[r.connectionId] || (r.connectionId ? r.connectionId.slice(0, 8) : "-");
      const tk = r.tokens ? parseJson(r.tokens, {}) : {};
      const sent = r.promptTokens ?? tk.prompt_tokens ?? "-";
      const received = r.completionTokens ?? tk.completion_tokens ?? "-";
      return `${ts} | ${m} | ${p} | ${account} | ${sent} | ${received} | ${r.status || "-"}`;
    });
  } catch (e) {
    console.error("[usageRepo] getRecentLogs failed:", e.message);
    return [];
  }
}
