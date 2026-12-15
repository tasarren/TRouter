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

describe("early reset detection", () => {
  it("fires for a provider reset before schedule, marks own resets, ignores scheduled rollover", async () => {
    const q = await import("../../open-sse/services/quotaSnapshot.js");
    q.resetQuotaSnapshots();
    const events = [];
    const off = q.onEarlyReset((e) => events.push(e));
    const h = (used, reset) => new Headers({ "x-codex-primary-window-minutes": "10080", "x-codex-primary-used-percent": String(used), "x-codex-primary-reset-at": String(reset) });
    const later = Math.floor(Date.now() / 1000) + 86400;
    q.recordQuotaHeaders("codex", "acc1", h(60, later));
    q.recordQuotaHeaders("codex", "acc1", h(0, later + 7 * 86400)); // early
    q.recordQuotaHeaders("codex", "acc2", h(60, later));
    q.markOwnReset("acc2");
    q.recordQuotaHeaders("codex", "acc2", h(1, later + 7 * 86400)); // our own spend
    // Small drop near the end of the window (header vs usage-API noise): not a reset.
    const soon = Math.floor(Date.now() / 1000) + 240;
    q.recordQuotaHeaders("codex", "acc4", h(81, soon));
    q.recordQuotaHeaders("codex", "acc4", h(77, soon));
    q.recordQuotaHeaders("codex", "acc5", h(81, later));
    q.recordQuotaHeaders("codex", "acc5", h(70, later)); // big drop but not near zero
    const past = Math.floor(Date.now() / 1000) - 10;
    q.recordQuotaHeaders("codex", "acc3", h(90, past));
    q.recordQuotaHeaders("codex", "acc3", h(0, past + 7 * 86400)); // scheduled rollover
    off();
    expect(events.map((e) => [e.connectionId, e.own])).toEqual([["acc1", false], ["acc2", true]]);
  });
});

describe("quota spikes", () => {
  it("fires for a ≥3 point jump between two responses, not for small steps or a new cycle", async () => {
    const q = await import("../../open-sse/services/quotaSnapshot.js");
    q.resetQuotaSnapshots();
    const events = [];
    const off = q.onQuotaSpike((e) => events.push(e));
    const h = (used, reset) => new Headers({
      "anthropic-ratelimit-unified-5h-utilization": String(used),
      "anthropic-ratelimit-unified-5h-reset": String(reset),
    });
    const r = Math.floor(Date.now() / 1000) + 3600;
    q.recordQuotaHeaders("claude", "a", h(0.70, r));
    q.recordQuotaHeaders("claude", "a", h(0.71, r)); // +1: normal
    q.recordQuotaHeaders("claude", "a", h(0.77, r)); // +6: spike
    q.recordQuotaHeaders("claude", "a", h(0.02, r + 18000)); // new cycle
    q.recordQuotaHeaders("claude", "a", h(0.10, r + 18000)); // +8: spike
    off();
    expect(events.map((e) => Math.round((e.to - e.from) * 100))).toEqual([6, 8]);
  });
});
