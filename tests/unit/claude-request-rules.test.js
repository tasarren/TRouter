// Claude request rules kept from upstream 85e9243f without its identity changes.
import { describe, it, expect } from "vitest";
import { sanitizeClaudeRequestParams, classifyClaudeError, isUnifiedRateLimitRejection } from "../../open-sse/utils/claudeRequestRules.js";

describe("sanitizeClaudeRequestParams", () => {
  it("drops top_k, and top_p next to temperature", () => {
    const out = sanitizeClaudeRequestParams({ model: "claude-sonnet-5", top_k: 5, top_p: 0.9, temperature: 1, max_tokens: 10 }, "claude");
    expect(out).toEqual({ model: "claude-sonnet-5", temperature: 1, max_tokens: 10 });
  });

  it("keeps top_p >= 0.95 with thinking and no temperature", () => {
    const body = { model: "claude-sonnet-5", top_p: 0.95, thinking: { type: "enabled", budget_tokens: 1024 } };
    expect(sanitizeClaudeRequestParams(body, "claude")).toBe(body);
  });

  it("forced tool_choice with thinking: drops thinking when the model can disable it", () => {
    const out = sanitizeClaudeRequestParams({ model: "claude-sonnet-5", tool_choice: { type: "any" }, thinking: { type: "enabled", budget_tokens: 1024 } }, "claude");
    expect(out.thinking).toBeUndefined();
    expect(out.tool_choice).toEqual({ type: "any" });
  });

  it("forced tool_choice on a model that cannot disable thinking becomes auto", () => {
    const out = sanitizeClaudeRequestParams({ model: "claude-fable-5-2", tool_choice: { type: "tool", name: "x", disable_parallel_tool_use: true }, thinking: { type: "adaptive" } }, "claude");
    expect(out.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
    expect(out.thinking).toEqual({ type: "adaptive" });
  });

  it("returns the same object when nothing changes", () => {
    const body = { model: "claude-sonnet-5", max_tokens: 10, temperature: 0.5 };
    expect(sanitizeClaudeRequestParams(body, "claude")).toBe(body);
  });
});

describe("classifyClaudeError", () => {
  const h = (o) => new Headers(o);

  it("unified 5h rejection locks the account until the real reset", () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const out = classifyClaudeError(429, "rate limited", h({ "anthropic-ratelimit-unified-5h-status": "rejected", "anthropic-ratelimit-unified-5h-reset": String(reset) }));
    expect(out.requestScoped).toBe(false);
    expect(out.errorScope).toBe("quota");
    expect(Math.abs(out.resetsAtMs - reset * 1000)).toBeLessThan(1000);
  });

  it("overage-only rejection with healthy shared windows is not a quota lock", () => {
    const headers = h({
      "anthropic-ratelimit-unified-status": "rejected",
      "anthropic-ratelimit-unified-overage-status": "rejected",
      "anthropic-ratelimit-unified-5h-status": "allowed",
      "anthropic-ratelimit-unified-7d-status": "allowed_warning",
    });
    expect(isUnifiedRateLimitRejection(headers)).toBe(false);
    expect(classifyClaudeError(429, "x", headers)).toEqual({ requestScoped: true, errorScope: "model" });
  });

  it("transport reset on 502 is request-scoped", () => {
    expect(classifyClaudeError(502, "socket hang up", h({}))).toEqual({ requestScoped: true, errorScope: "transport" });
  });

  it("other statuses fall back to the generic rules", () => {
    expect(classifyClaudeError(400, "bad request", h({}))).toBeNull();
    expect(classifyClaudeError(500, "oops", h({}))).toBeNull();
  });
});
