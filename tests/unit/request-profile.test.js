// Request profile: validation, layering, header/beta application and body options.
// A4: an empty profile leaves the outgoing request exactly as today.
// A5: one field changes only its own header or body item.
import { describe, it, expect } from "vitest";
import {
  normalizeProfile, mergeProfiles, applyProfileHeaders, resolveRequestProfile, profileBodyOption, CLAUDE_PRESETS,
} from "../../open-sse/providers/requestProfile.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { applyCloaking } from "../../open-sse/utils/claudeCloaking.js";

const OAUTH = "sk-ant-oat01-test";
const claudeHeaders = (requestProfile) => {
  const headers = new DefaultExecutor("claude").buildHeaders({ accessToken: OAUTH, rawHeaders: {} }, true, undefined, "claude-opus-5-5", { model: "claude-opus-5-5" });
  return applyProfileHeaders(headers, requestProfile);
};
const beta = (h) => (h["Anthropic-Beta"] || "").split(",");

describe("normalizeProfile (API boundary)", () => {
  it("empty input clears the profile", () => {
    expect(normalizeProfile(null)).toEqual({ profile: null });
    expect(normalizeProfile({ headers: {}, betas: { "fast-mode-2026-02-01": "auto" }, betaExtra: "", body: {} })).toEqual({ profile: null });
  });

  it("rejects blocked, malformed and injected headers", () => {
    expect(normalizeProfile({ headers: { Authorization: "x" } }).error).toMatch(/cannot be overridden/);
    expect(normalizeProfile({ headers: { "x-api-key": "x" } }).error).toMatch(/cannot be overridden/);
    expect(normalizeProfile({ headers: { "Bad Name": "x" } }).error).toMatch(/Invalid header name/);
    expect(normalizeProfile({ headers: { "X-App": "a\r\nInjected: 1" } }).error).toMatch(/Invalid value/);
  });

  it("rejects unknown modes and non-boolean switches", () => {
    expect(normalizeProfile({ betas: { "fast-mode-2026-02-01": "sometimes" } }).error).toMatch(/Invalid mode/);
    expect(normalizeProfile({ body: { billingLine: "yes" } }).error).toMatch(/true or false/);
    expect(normalizeProfile({ body: { cch: "signed" } }).error).toMatch(/cch/);
    expect(normalizeProfile({ betaExtra: "a,b;rm" }).error).toMatch(/comma-separated/);
  });

  it("drops auto beta entries and keeps the rest", () => {
    const { profile } = normalizeProfile({ betas: { a1b: "auto", "fast-mode-2026-02-01": "never" }, betaExtra: " x-1 , y-2 " });
    expect(profile.betas).toEqual({ "fast-mode-2026-02-01": "never" });
    expect(profile.betaExtra).toBe("x-1,y-2");
  });

  it("every preset is valid", () => {
    for (const { profile } of Object.values(CLAUDE_PRESETS)) expect(normalizeProfile(profile).error).toBeUndefined();
  });
});

describe("layering", () => {
  it("account wins over provider, field by field", () => {
    const merged = resolveRequestProfile(
      { profile: { headers: { "X-App": "cli", "X-Stainless-Os": "Linux" }, betas: { a: "never" }, betaExtra: "", body: { cch: "none" } } },
      { providerSpecificData: { requestProfile: { headers: { "X-App": "vscode" }, betas: {}, betaExtra: "", body: { billingLine: false } } } },
    );
    expect(merged.headers).toEqual({ "X-App": "vscode", "X-Stainless-Os": "Linux" });
    expect(merged.betas).toEqual({ a: "never" });
    expect(merged.body).toEqual({ cch: "none", billingLine: false });
  });

  it("no layers gives an empty profile", () => {
    expect(mergeProfiles(null, undefined)).toEqual({ headers: {}, betas: {}, betaExtra: "", body: {} });
  });
});

describe("applyProfileHeaders on real Claude headers", () => {
  it("A4: empty profile leaves headers exactly as today", () => {
    expect(claudeHeaders(mergeProfiles())).toEqual(claudeHeaders(null));
  });

  it("A5: never removes one flag, always adds one, nothing else changes", () => {
    const before = claudeHeaders(null);
    const after = claudeHeaders({ headers: {}, betas: { "fast-mode-2026-02-01": "never", "inline-tools-2026-09-15": "always" }, betaExtra: "", body: {} });
    expect(beta(before)).toContain("fast-mode-2026-02-01");
    expect(beta(after)).not.toContain("fast-mode-2026-02-01");
    expect(beta(after)).toContain("inline-tools-2026-09-15");
    const { "Anthropic-Beta": _a, ...restBefore } = before;
    const { "Anthropic-Beta": _b, ...restAfter } = after;
    expect(restAfter).toEqual(restBefore);
  });

  it("A5: a header value replaces case-insensitively; empty string removes it", () => {
    const after = claudeHeaders({ headers: { "user-agent": "claude-cli/2.1.337 (external, cli)", "X-Stainless-Helper-Method": "" }, betas: {}, betaExtra: "", body: {} });
    expect(after["user-agent"]).toBe("claude-cli/2.1.337 (external, cli)");
    expect(after["User-Agent"]).toBeUndefined();
    expect(Object.keys(after).some((k) => k.toLowerCase() === "x-stainless-helper-method")).toBe(false);
  });
});

describe("body options", () => {
  const body = { model: "claude-opus-5-5", messages: [{ role: "user", content: "hi" }] };

  it("defaults keep today's billing line with a random cch and sdk-cli", () => {
    const out = applyCloaking(body, OAUTH, "s1", null);
    expect(out.system[0].text).toMatch(/^x-anthropic-billing-header: cc_version=\d+\.\d+\.\d+\.[0-9a-f]{3}; cc_entrypoint=sdk-cli; cch=[0-9a-f]{5};$/);
    expect(out.metadata.user_id).toMatch(/device_id/);
  });

  it("cch none and entrypoint cli match the real 2.1.337 interactive client", () => {
    const out = applyCloaking(body, OAUTH, "s1", { body: { cch: "none", entrypoint: "cli" } });
    expect(out.system[0].text).toMatch(/^x-anthropic-billing-header: cc_version=\S+; cc_entrypoint=cli;$/);
  });

  it("billingLine and fakeUserId can be turned off", () => {
    const out = applyCloaking(body, OAUTH, "s1", { body: { billingLine: false, fakeUserId: false } });
    expect(out.system).toBeUndefined();
    expect(out.metadata).toBeUndefined();
  });

  it("option defaults", () => {
    expect(profileBodyOption(null, "toolSuffix")).toBe(true);
    expect(profileBodyOption({ body: { toolSuffix: false } }, "toolSuffix")).toBe(false);
  });
});
