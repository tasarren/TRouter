import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getQuotaSnapshot } from "open-sse/services/quotaSnapshot.js";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "trouter-telemetry-"));
const key = "dedicated-test-key";
const now = Date.now();
const resetAt = now + 3600000;
const event = { id: "stable-1", at: now - 100, provider: "codex", model: "gpt-5.3-codex[1m]", accountId: "exact-id", input: 10, output: 5, cached: 3, cacheWrite: 1, reasoning: 2, status: "ok", durationMs: 42, quota: [{ window: "5h", used: 0.9, resetAt }] };
let POST, summary, dashboardSummary, requests, series, adapter, session, usage;

beforeAll(async () => {
  vi.stubEnv("DATA_DIR", dataDir);
  vi.stubEnv("JWT_SECRET", "test-dashboard-jwt");
  vi.stubEnv("TROUTER_TELEMETRY_KEY", key);
  ({ POST } = await import("@/app/api/v1/trouter/usage/ingest/route.js"));
  ({ GET: summary } = await import("@/app/api/v1/trouter/usage/quota-summary/route.js"));
  ({ GET: dashboardSummary } = await import("@/app/api/usage/external-summary/route.js"));
  ({ GET: requests } = await import("@/app/api/usage/requests/route.js"));
  ({ GET: series } = await import("@/app/api/usage/series/route.js"));
  session = await import("@/lib/auth/dashboardSession.js");
  usage = await import("@/lib/db/repos/usageRepo.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  adapter.run(`INSERT INTO providerConnections (id, provider, authType, name, email, data, createdAt, updatedAt)
    VALUES ('account-1','codex','oauth','Codex fixture','email@example.test',?,datetime('now'),datetime('now'))`, [JSON.stringify({ providerSpecificData: { chatgptAccountId: "exact-id" }, accessToken: "not-for-telemetry" })]);
});

afterAll(() => {
  adapter?.close();
  vi.unstubAllEnvs();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const authorization = `Bearer ${key}`;
const ingest = (events, auth = authorization) => POST(new Request("http://test/v1/trouter/usage/ingest", {
  method: "POST", headers: { authorization: auth }, body: JSON.stringify({ events }),
}));
const getSummary = (auth = authorization) => summary(new Request("http://test/v1/trouter/usage/quota-summary", { headers: { authorization: auth } }));
const dashboard = (cookie = "") => dashboardSummary(new NextRequest("http://test/api/usage/external-summary", { headers: { authorization, cookie } }));

it("fails closed and rejects unknown data, oversized bodies, and invalid numbers", async () => {
  vi.stubEnv("TROUTER_TELEMETRY_KEY", undefined);
  expect((await ingest([event])).status).toBe(401);
  expect((await getSummary()).status).toBe(401);
  vi.stubEnv("TROUTER_TELEMETRY_KEY", key);
  expect((await ingest([event], "Bearer ordinary-inference-key")).status).toBe(401);
  expect((await getSummary("Bearer ordinary-inference-key")).status).toBe(401);
  expect((await ingest([event, { ...event, prompt: "not allowed" }])).status).toBe(400);
  expect((await ingest([{ ...event, output: "5" }])).status).toBe(400);
  expect((await ingest([{ ...event, quota: [{ window: "5h", used: 90, resetAt }] }])).status).toBe(400);
  expect((await ingest(Array.from({ length: 101 }, () => event))).status).toBe(413);
  expect((await ingest([{ ...event, model: "a".repeat(130 * 1024) }])).status).toBe(413);
  expect(adapter.get("SELECT COUNT(*) AS n FROM usageHistory").n).toBe(0);
  expect((await dashboard()).status).toBe(401);
});

it("matches Google AI Ultra reports to the Antigravity account by email hash, without a misuse notification", async () => {
  const { createHash } = await import("node:crypto");
  adapter.run(`INSERT INTO providerConnections (id, provider, authType, name, email, data, createdAt, updatedAt)
    VALUES ('agy-1','antigravity','oauth','Ultra fixture','Ultra@Example.test','{}',datetime('now'),datetime('now'))`);
  try {
    const hash = createHash("sha256").update("ultra@example.test").digest("hex");
    const google = { ...event, id: "agy-match", provider: "google-ai-plan", model: "gemini-4-neon", accountId: hash, quota: undefined };
    expect(await (await ingest([google, { ...google, id: "agy-raw", accountId: "ultra@example.test" }])).json()).toEqual({ accepted: 2, duplicates: 0 });
    expect(adapter.all("SELECT provider, connectionId, json_extract(meta, '$.channel') AS channel FROM usageHistory ORDER BY id").map((r) => ({ ...r })))
      .toEqual([{ provider: "antigravity", connectionId: "agy-1", channel: "google-ai-plan" }, { provider: "antigravity", connectionId: null, channel: "google-ai-plan" }]);
    expect(adapter.get("SELECT COUNT(*) AS n FROM notifications").n).toBe(0);
    expect((await (await getSummary()).json()).google.connectionId).toBe("agy-1");
  } finally {
    adapter.run("DELETE FROM usageHistory"); adapter.run("DELETE FROM usageDaily"); adapter.run("DELETE FROM providerConnections WHERE id = 'agy-1'");
  }
});

it("drops reports for models named like a TRouter combo", async () => {
  adapter.run(`INSERT INTO combos (id, name, models, createdAt, updatedAt) VALUES ('combo-1', 'Senior', '[]', datetime('now'), datetime('now'))`);
  try {
    expect(await (await ingest([{ ...event, id: "combo-step", provider: "local", model: "Senior", accountId: undefined }])).json())
      .toEqual({ accepted: 0, duplicates: 0, routed: 1 });
    expect(adapter.get("SELECT COUNT(*) AS n FROM usageHistory").n).toBe(0);
  } finally {
    adapter.run(`DELETE FROM combos WHERE id = 'combo-1'`);
  }
});

it("stores direct reports once, matches only exact Codex IDs, and leaves routing quota untouched", async () => {
  const google = { ...event, provider: "google-ai-plan", id: "google", quota: undefined, limit: { kind: "allowance", resetAt }, model: "gemini-plan" };
  const batch = [event, { ...event, id: "stable-2" }, { ...event, id: "case", accountId: "Exact-id" }, { ...event, id: "email", accountId: "email@example.test" }, { ...event, id: "foreign", provider: "claude" }, google, { ...google, id: "not-plan", provider: "google", input: 100 }];
  expect(await (await ingest(batch)).json()).toEqual({ accepted: 7, duplicates: 0 });
  expect(await (await ingest(batch)).json()).toEqual({ accepted: 0, duplicates: 7 });
  expect(await (await ingest([{ ...event, id: "new-batch" }])).json()).toEqual({ accepted: 1, duplicates: 0 });
  await usage.saveRequestUsage({ provider: event.provider, model: event.model, connectionId: "account-1", timestamp: new Date(event.at).toISOString(), tokens: { input_tokens: 10, output_tokens: 5 } });
  const notifications = adapter.all("SELECT kind, connectionId, data FROM notifications");
  expect(notifications).toHaveLength(1);
  expect(notifications[0]).toMatchObject({ kind: "usage.outside_trouter", connectionId: "account-1" });
  expect(JSON.parse(notifications[0].data).link).toContain("?source=opencode&");
  expect(adapter.get("SELECT COUNT(*) AS n FROM usageHistory WHERE externalEventId IS NOT NULL AND connectionId IS NOT NULL").n).toBe(3);
  expect(getQuotaSnapshot("account-1")).toBeNull();
  expect(adapter.get("SELECT COUNT(*) AS n FROM usageHistory WHERE meta LIKE '%quotaAfter%'").n).toBe(0);

  const account = { id: "account-1", name: "Codex fixture", provider: "codex", windows: event.quota, at: event.at };
  const googleResult = { input: 10, output: 5, models: [{ model: "gemini-plan", input: 10, output: 5 }], limit: google.limit, pilotEndsAt: Date.UTC(2027, 0, 9) };
  expect(await (await getSummary()).json()).toEqual({ accounts: [account], google: googleResult });
  const token = await session.createDashboardAuthToken();
  expect(await (await dashboard(`auth_token=${token}`)).json()).toEqual({ google: googleResult });

  const filter = (source) => new Request(`http://test/api/usage?from=${now - 1000}&to=${now + 1000}&source=${source}`);
  const direct = await (await requests(filter("opencode"))).json();
  expect(direct.total).toBe(8);
  expect(direct.items.every((r) => r.source === "opencode")).toBe(true);
  expect(direct.items.find((r) => r.connectionId === "account-1")).toMatchObject({ quotaAfter: { "5h": { used: 0.9, resetAt } }, quotaUsed: null, latencyMs: 42 });
  expect((await (await requests(filter("trouter"))).json()).items).toMatchObject([{ source: "trouter" }]);
  expect((await (await series(filter("opencode"))).json()).totals.requests).toBe(8);
  expect((await (await series(filter("trouter"))).json()).totals.requests).toBe(1);
  expect((await series(filter("unknown"))).status).toBe(400);
});
