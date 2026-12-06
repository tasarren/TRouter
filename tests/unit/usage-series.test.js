// Usage analytics: metric columns, failed-request rows, latency percentiles,
// bucket sizing, extra presets and custom ranges.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;
const now = Date.now();
const ago = (ms) => new Date(now - ms).toISOString();

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-usage-series-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  for (let i = 1; i <= 10; i++) {
    await db.saveRequestUsage({
      provider: "claude", model: "opus", timestamp: ago(i * 1000), connectionId: "a1",
      tokens: { prompt_tokens: 100, completion_tokens: 10, cached_tokens: 80, cache_creation_input_tokens: 5, reasoning_tokens: 3 },
      latency: { ttft: i * 10, total: i * 100 },
    });
  }
  await db.saveRequestUsage({
    provider: "claude", model: "opus", timestamp: ago(500), connectionId: "a1", tokens: {},
    status: "error", statusCode: 429, latency: { total: 50 },
  });
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("usage series", () => {
  it("sums token types, counts errors and computes latency percentiles", async () => {
    const s = await db.getUsageSeries({ from: now - 60000, to: now });
    expect(s.totals).toMatchObject({ requests: 11, errors: 1, input: 1000, cached: 800, cacheWrite: 50, output: 100, reasoning: 30 });
    expect(s.totals.p50).toBe(500); // sorted [50,100..1000]: 6th of 11
    expect(s.totals.p99).toBe(1000);
    expect(s.totals.ttftP95).toBe(100);
  });

  it("buckets down to one second", async () => {
    const s = await db.getUsageSeries({ from: now - 20000, to: now, bucketMs: 1000 });
    expect(s.bucketMs).toBe(1000);
    expect(s.buckets).toHaveLength(20);
    expect(s.buckets.reduce((n, b) => n + b.requests, 0)).toBe(11);
  });

  it("auto bucket keeps the count small", () => {
    expect(db.pickBucketMs(60000)).toBe(1000);
    expect(db.pickBucketMs(86400000)).toBe(900000);
    expect(db.pickBucketMs(30 * 86400000)).toBe(3 * 3600000);
    expect(db.pickBucketMs(86400000, 1000)).toBe(30000); // 1s over a day exceeds the hard cap
  });

  it("groups by status and filters to failures", async () => {
    const s = await db.getUsageSeries({ from: now - 60000, to: now, groupBy: "status" });
    expect(Object.fromEntries(s.breakdown.map((g) => [g.key, g.requests]))).toEqual({ ok: 10, 429: 1 });
    const errors = await db.getUsageSeries({ from: now - 60000, to: now, status: "error" });
    expect(errors.totals).toMatchObject({ requests: 1, errors: 1, input: 0 });
  });

  it("keeps failures out of the classic stats and recent list", async () => {
    for (const period of ["24h", "48h", "14d"]) {
      const stats = await db.getUsageStats(period);
      expect(stats.totalRequests).toBe(10);
      expect(stats.totalCachedTokens).toBe(800);
    }
    const custom = await db.getUsageStats("custom", { from: now - 5500, to: now });
    expect(custom.totalRequests).toBe(5);
    expect((await db.getActiveRequests()).recentRequests.every((r) => r.status !== "error")).toBe(true);
  });

  it("resolves presets to ranges", () => {
    expect(db.resolveRange("48h", null, now)).toEqual({ from: now - 2 * 86400000, to: now });
    const week = db.resolveRange("7d", null, now);
    expect(new Date(week.from).getHours()).toBe(0);
    expect(db.resolveRange("bogus", null, now)).toBeNull();
  });
});

describe("usage metrics migration", () => {
  it("backfills cache and reasoning columns from the tokens JSON", async () => {
    const m002 = (await import("@/lib/db/migrations/002-usage-metrics.js")).default;
    const { getAdapter } = await import("@/lib/db/driver.js");
    const adapter = await getAdapter();
    adapter.run(
      `INSERT INTO usageHistory(timestamp, provider, model, promptTokens, completionTokens, status, tokens) VALUES(?, 'x', 'legacy', 10, 1, 'ok', ?)`,
      [ago(100), JSON.stringify({ cache_read_input_tokens: 7, cache_creation_input_tokens: 2, reasoning_tokens: 4 })]
    );
    m002.up(adapter);
    const row = adapter.get(`SELECT cachedTokens, cacheWriteTokens, reasoningTokens FROM usageHistory WHERE model = 'legacy'`);
    expect(row).toEqual({ cachedTokens: 7, cacheWriteTokens: 2, reasoningTokens: 4 });
  });
});
