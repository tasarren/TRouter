// reset-first: accounts whose unused quota resets soonest go first (waste score), exhausted
// accounts are skipped, the current account is kept unless another is clearly better.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";

const HOUR = 3_600_000;
const now = Date.now();
const claudeHeaders = (used7d, resetHours, used5h = 0.1) => new Headers({
  "anthropic-ratelimit-unified-5h-utilization": String(used5h),
  "anthropic-ratelimit-unified-5h-reset": String(Math.floor((now + 3 * HOUR) / 1000)),
  "anthropic-ratelimit-unified-7d-utilization": String(used7d),
  "anthropic-ratelimit-unified-7d-reset": String(Math.floor((now + resetHours * HOUR) / 1000)),
});

let q;
beforeEach(async () => {
  q = await import("open-sse/services/quotaSnapshot.js");
  q.resetQuotaSnapshots();
});

describe("waste score ranking", () => {
  const conns = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("prefers the account whose weekly quota resets in 2 days over 5 days", () => {
    q.recordQuotaHeaders("claude", "a", claudeHeaders(0.3, 120));
    q.recordQuotaHeaders("claude", "b", claudeHeaders(0.3, 48));
    expect(q.pickResetFirst(conns).c.id).toBe("b");
  });

  it("skips an account with an exhausted 5h window", () => {
    q.recordQuotaHeaders("claude", "a", claudeHeaders(0.3, 120));
    q.recordQuotaHeaders("claude", "b", claudeHeaders(0.3, 48, 1));
    expect(q.pickResetFirst(conns).c.id).toBe("a");
  });

  it("keeps the current account unless another scores 25% higher", () => {
    q.recordQuotaHeaders("claude", "a", claudeHeaders(0.3, 60));
    q.recordQuotaHeaders("claude", "b", claudeHeaders(0.3, 50));
    expect(q.pickResetFirst(conns, "a").c.id).toBe("a");
    q.recordQuotaHeaders("claude", "b", claudeHeaders(0.3, 30));
    expect(q.pickResetFirst(conns, "a").c.id).toBe("b");
  });

  it("puts accounts without data after known ones, by priority", () => {
    expect(q.pickResetFirst(conns).c.id).toBe("a");
    q.recordQuotaHeaders("claude", "c", claudeHeaders(0.9, 150));
    expect(q.pickResetFirst(conns).c.id).toBe("c");
  });

  it("uses all accounts when every one is exhausted", () => {
    for (const id of ["a", "b", "c"]) q.recordQuotaHeaders("claude", id, claudeHeaders(1, 48));
    expect(q.pickResetFirst(conns).c.id).toBe("a");
  });

  it("reads usage-API rows; Codex prolite 'session' is the 7d window", () => {
    const reset = new Date(now + 90 * HOUR).toISOString();
    q.recordQuotaUsage("codex", "p", { quotas: { session: { used: 49, resetAt: reset, windowSeconds: 604800 } } });
    q.recordQuotaUsage("claude", "c1", { quotas: { "session (5h)": { used: 20, resetAt: reset }, "weekly (7d)": { used: 60, resetAt: reset } } });
    q.recordQuotaUsage("opencode-go", "o", { quotas: { Rolling: { used: 5, resetAt: reset }, Weekly: { used: 10, resetAt: reset }, Monthly: { used: 50, resetAt: reset } } });
    expect(Object.keys(q.getQuotaSnapshot("p").windows)).toEqual(["7d"]);
    expect(q.getQuotaSnapshot("c1").windows["7d"].used).toBeCloseTo(0.6);
    expect(Object.keys(q.getQuotaSnapshot("o").windows).sort()).toEqual(["30d", "5h", "7d"]);
    expect(q.quotaScore("o").label).toMatch(/^30d 50% left/);
  });
});

describe("reset-first in getProviderCredentials", () => {
  const originalDataDir = process.env.DATA_DIR;
  let tempDir;
  let auth;
  let ids;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-reset-first-"));
    process.env.DATA_DIR = tempDir;
    vi.resetModules();
    const db = await import("@/lib/db/index.js");
    await db.initDb();
    vi.doMock("open-sse/services/usage.js", () => ({ getUsageForProvider: vi.fn(async () => ({ message: "offline" })) }));
    auth = await import("@/sse/services/auth.js");
    q = await import("open-sse/services/quotaSnapshot.js");
    await db.updateSettings({ providerStrategies: { claude: { fallbackStrategy: "reset-first" } } });
    ids = {};
    for (const name of ["FiveDays", "TwoDays"]) {
      ids[name] = (await db.createProviderConnection({ provider: "claude", authType: "apikey", name, apiKey: `k-${name}`, isActive: true })).id;
    }
  });

  afterAll(() => {
    vi.doUnmock("open-sse/services/usage.js");
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  it("serves from the account that resets first, and leaves it once exhausted", async () => {
    q.recordQuotaHeaders("claude", ids.FiveDays, claudeHeaders(0.2, 120));
    q.recordQuotaHeaders("claude", ids.TwoDays, claudeHeaders(0.3, 48));
    expect((await auth.getProviderCredentials("claude", null, "m", { sessionKey: "s1" })).connectionName).toBe("TwoDays");
    q.recordQuotaHeaders("claude", ids.TwoDays, claudeHeaders(0.3, 48, 1));
    expect((await auth.getProviderCredentials("claude", null, "m", { sessionKey: "s1" })).connectionName).toBe("FiveDays");
  });
});

describe("quota tracker expiring-first sort", () => {
  it("orders like reset-first: score desc, unscored next, exhausted last", async () => {
    const { sortVisibleConnections } = await import("@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js");
    const conns = [
      { id: "five", provider: "claude", name: "FiveDays" },
      { id: "dead", provider: "claude", name: "Dead" },
      { id: "none", provider: "claude", name: "NoData" },
      { id: "two", provider: "claude", name: "TwoDays" },
    ];
    const quotaData = {
      five: { quotas: [{ resetAt: new Date(Date.now() + 3600_000).toISOString() }], raw: { routing: { exhausted: false, score: 0.004 } } },
      dead: { quotas: [], raw: { routing: { exhausted: true, score: 0 } } },
      none: { quotas: [], raw: {} },
      two: { quotas: [], raw: { routing: { exhausted: false, score: 0.012 } } },
    };
    const order = sortVisibleConnections(conns, quotaData, true, "claude", "default").map((c) => c.id);
    expect(order).toEqual(["two", "five", "none", "dead"]);
  });
});
