import { describe, it, expect, vi } from "vitest";

const added = [];
const rows = [
  { id: 1, timestamp: "2026-12-15T15:01:00Z", model: "claude-opus-5-5", promptTokens: 453314, cachedTokens: 453000, cacheWriteTokens: 0, completionTokens: 200 },
  { id: 2, timestamp: "2026-12-15T15:01:20Z", model: "claude-opus-5-5", promptTokens: 444869, cachedTokens: 17795, cacheWriteTokens: 427000, completionTokens: 300 },
];
vi.mock("@/lib/db/driver.js", () => ({
  getAdapter: async () => ({
    get: () => ({ name: "TASA", email: null }),
    all: () => rows,
  }),
}));
vi.mock("@/lib/db/repos/notificationsRepo.js", () => ({ addNotification: async (n) => { added.push(n); return true; } }));

const { handleSpike } = await import("../../src/shared/services/quotaEvents.js");

describe("quota spike notification", () => {
  it("names the cold-cache request and links to the requests", async () => {
    const at = Date.parse("2026-12-15T15:01:25Z");
    await handleSpike({ provider: "claude", connectionId: "acc", window: "5h", from: 0.71, to: 0.77, since: at - 30000, at });
    expect(added).toHaveLength(1);
    expect(added[0].title).toBe("TASA: 5h quota jumped 6 points");
    expect(added[0].body).toContain("1 of 2 requests had a cold cache (445k in, 4% cached)");
    expect(added[0].data.link).toMatch(/^\/dashboard\/usage\?tab=details&account=acc&from=\d+&to=\d+$/);
  });
});
