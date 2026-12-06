// Chat combos: per-combo strategy (the global round-robin is ignored), Claude "[1m]"
// members, per-member cache TTL and the x-trouter-* response headers.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { resetFallbackSticky } from "../../open-sse/services/combo.js";
import { recordQuotaHeaders, getQuotaSnapshot, resetQuotaSnapshots } from "../../open-sse/services/quotaSnapshot.js";

const fx = vi.hoisted(() => ({
  combos: [{ id: "c1", name: "Senior", models: ["cc/claude-opus-5-5[1m]", "cx/gpt-6.2-sol[1m]"] }],
  settings: {},
}));
const mocks = vi.hoisted(() => ({ handleChatCore: vi.fn() }));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => fx.settings,
  getModelAliases: async () => ({}),
  getComboByName: async (name) => fx.combos.find((c) => c.name === name) || null,
  getProviderNodes: async () => [],
  getCombos: async () => fx.combos,
  getProviderConnections: async () => [],
  getProviderConnectionById: async () => null,
  getCustomModels: async () => [],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => fx.combos }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async () => null }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: vi.fn() }));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: async () => ({ connectionId: "conn", connectionName: "mock" }),
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: false })),
  clearAccountError: vi.fn(),
  extractApiKey: () => null,
  isValidApiKey: async () => true,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_p, c) => ({ ...c }),
  updateProviderCredentials: vi.fn(),
}));
vi.mock("open-sse/handlers/chatCore.js", () => ({ handleChatCore: mocks.handleChatCore }));

const { handleChat } = await import("../../src/sse/handlers/chat.js");

const ok = () => ({ success: true, response: Response.json({ choices: [{ message: { content: "hi" } }] }) });
const chat = (model = "Senior") => handleChat(new Request("http://localhost/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", "anthropic-beta": "tools-2024" },
  body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  resetFallbackSticky();
  resetQuotaSnapshots();
  fx.settings = {
    comboStrategy: "round-robin",
    claudeCacheTtl: "5m",
    comboStrategies: { Senior: { memberCacheTtl: { "cc/claude-opus-5-5[1m]": "1h" } } },
  };
  mocks.handleChatCore.mockImplementation(async () => ok());
});

describe("chat combo members", () => {
  it("serves from the first member every time: the global round-robin does not apply", async () => {
    await chat();
    await chat();
    expect(mocks.handleChatCore.mock.calls.map(([a]) => a.modelInfo.provider)).toEqual(["claude", "claude"]);
  });

  it("sends a Claude [1m] member as the bare model with the 1M beta and the member cache TTL", async () => {
    const r = await chat();
    const [args] = mocks.handleChatCore.mock.calls[0];
    expect(args.modelInfo.model).toBe("claude-opus-5-5");
    expect(args.clientRawRequest.headers["anthropic-beta"]).toBe("tools-2024,context-1m-2025-08-07");
    expect(args.credentials.claudeCacheTtl).toBe("1h");
    expect(r.headers.get("x-trouter-model")).toBe("cc/claude-opus-5-5[1m]");
    expect(r.headers.get("x-trouter-cache-ttl")).toBe("3600");
  });

  it("strips Codex [1m] like a direct request and sends no cache TTL header for a non-Claude member", async () => {
    mocks.handleChatCore.mockImplementation(async ({ modelInfo }) => (modelInfo.provider === "claude"
      ? { success: false, status: 429, error: "rate limit", response: Response.json({ error: { message: "rate limit" } }, { status: 429 }) }
      : ok()));
    const r = await chat();
    const [, second] = mocks.handleChatCore.mock.calls.map(([a]) => a.modelInfo);
    expect(second).toEqual({ provider: "codex", model: "gpt-6.2-sol" });
    expect(mocks.handleChatCore.mock.calls[1][0].clientRawRequest.headers["anthropic-beta"]).toBe("tools-2024");
    expect(r.headers.get("x-trouter-model")).toBe("cx/gpt-6.2-sol[1m]");
    expect(r.headers.get("x-trouter-cache-ttl")).toBeNull();
  });

  it("uses the global claudeCacheTtl for a direct Claude request", async () => {
    const r = await chat("cc/claude-opus-5-5");
    expect(mocks.handleChatCore.mock.calls[0][0].credentials.claudeCacheTtl).toBe("5m");
    expect(r.headers.get("x-trouter-cache-ttl")).toBe("300");
  });

  it("keeps the [1m] suffix of a direct request in x-trouter-model", async () => {
    const r = await chat("cc/claude-opus-5-5[1m]");
    expect(mocks.handleChatCore.mock.calls[0][0].modelInfo.model).toBe("claude-opus-5-5");
    expect(r.headers.get("x-trouter-model")).toBe("cc/claude-opus-5-5[1m]");
  });

  it("adds the serving account, its live quota and the upstream request id", async () => {
    const reset5h = Math.floor(Date.now() / 1000) + 3600;
    const reset7d = reset5h + 86400;
    recordQuotaHeaders("claude", "conn", new Headers({
      "anthropic-ratelimit-unified-5h-utilization": "0.82",
      "anthropic-ratelimit-unified-5h-reset": String(reset5h),
      "anthropic-ratelimit-unified-7d-utilization": "0.34",
      "anthropic-ratelimit-unified-7d-reset": String(reset7d),
    }));
    mocks.handleChatCore.mockImplementation(async ({ credentials }) => {
      credentials.upstreamRequestId = "req_123";
      return ok();
    });
    const r = await chat("cc/claude-opus-5-5");
    expect(r.headers.get("x-trouter-account")).toBe("mock");
    expect(r.headers.get("x-trouter-quota")).toBe(`5h=0.82@${reset5h};7d=0.34@${reset7d}`);
    expect(r.headers.get("x-trouter-upstream-request-id")).toBe("req_123");
    expect(r.headers.get("x-9router-model")).toBeNull();
  });
});

describe("quota headers", () => {
  it("names Codex windows by length, not by slot, and drops expired windows", () => {
    const future = Math.floor(Date.now() / 1000) + 600;
    recordQuotaHeaders("codex", "cx-prolite", new Headers({
      "x-codex-primary-used-percent": "40", "x-codex-primary-window-minutes": "10080", "x-codex-primary-reset-at": String(future),
      "x-codex-secondary-used-percent": "0", "x-codex-secondary-window-minutes": "0",
    }));
    expect(getQuotaSnapshot("cx-prolite").windows).toEqual({ "7d": { used: 0.4, resetAt: future * 1000 } });
    recordQuotaHeaders("codex", "cx-old", new Headers({
      "x-codex-primary-used-percent": "10", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": "1000",
    }));
    expect(getQuotaSnapshot("cx-old")).toBeNull();
    recordQuotaHeaders("nan", "n1", new Headers({ "x-codex-primary-used-percent": "10" }));
    expect(getQuotaSnapshot("n1")).toBeNull();
  });
});
