import { describe, it, expect } from "vitest";
import { parseQuota, quotaRise } from "../../src/lib/db/repos/usageRepo.js";

const row = (before, after) => ({ meta: JSON.stringify({ quotaBefore: before, quotaAfter: after }) });

describe("quota parsing for the request list", () => {
  it("parses the x-trouter-quota format and skips empty fractions", () => {
    expect(parseQuota("5h=0.24@1797175800;7d=@1797364800")).toEqual({ "5h": { used: 0.24, resetAt: 1797175800000 } });
    expect(parseQuota("garbage")).toEqual({});
  });

  it("sums rises, ignores resets and tolerates Codex reset-at jitter", () => {
    const rows = [
      row("7d=0.50@1000", "7d=0.51@1001"),
      row("7d=0.51@1001", "7d=0.53@1000"), // +0.02, reset-at jitter 1 s
      row("7d=0.53@1000", "7d=0.00@9000"), // reset: new cycle, ignored
      row("7d=0.00@9000", "7d=0.01@9000"),
    ];
    expect(quotaRise(rows)["7d"]).toBeCloseTo(0.04);
  });
});

describe("quotaSeries", () => {
  it("credits tokens since the last step to the step bucket and flags early resets", async () => {
    const { quotaSeries } = await import("../../src/lib/db/repos/usageRepo.js");
    const rows = [
      { timestamp: "2026-12-15T00:10:00Z", connectionId: "a", promptTokens: 1000, cachedTokens: 900, cacheWriteTokens: 0, completionTokens: 10, meta: JSON.stringify({ quotaBefore: "7d=0.50@1797500000", quotaAfter: "7d=0.50@1797500000" }) },
      { timestamp: "2026-12-15T00:20:00Z", connectionId: "a", promptTokens: 1000, cachedTokens: 900, cacheWriteTokens: 0, completionTokens: 10, meta: JSON.stringify({ quotaBefore: "7d=0.50@1797500000", quotaAfter: "7d=0.51@1797500001" }) },
      { timestamp: "2026-12-15T01:10:00Z", connectionId: "a", promptTokens: 10, cachedTokens: 0, cacheWriteTokens: 0, completionTokens: 0, meta: JSON.stringify({ quotaBefore: "7d=0.51@1797500000", quotaAfter: "7d=0.00@1798100000" }) },
    ];
    const db = { all: () => rows };
    const from = Date.parse("2026-12-15T00:00:00Z");
    const q = quotaSeries(db, { from, to: from + 2 * 3600e3, step: 3600e3, count: 2 });
    expect(q.buckets[0].rise["a|7d"]).toBeCloseTo(0.01);
    expect(q.buckets[0].stepTokens["a|7d"]).toEqual({ uncached: 200, cached: 1800, cacheWrite: 0, output: 20 });
    expect(q.events).toHaveLength(1);
    expect(q.events[0]).toMatchObject({ key: "a|7d", from: 0.51, to: 0, early: true });
    expect(q.buckets[1].levels["a|7d"]).toBe(0);
  });
});
