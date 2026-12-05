// NINEROUTER_READONLY_OAUTH=1 blocks every refresh-token grant before it leaves the process.
import { describe, it, expect, afterEach } from "vitest";
import { proxyAwareFetch, isRefreshTokenGrant } from "../../open-sse/utils/proxyFetch.js";

afterEach(() => { delete process.env.NINEROUTER_READONLY_OAUTH; });

describe("isRefreshTokenGrant", () => {
  it("matches JSON, form and URLSearchParams bodies", () => {
    expect(isRefreshTokenGrant(JSON.stringify({ grant_type: "refresh_token", refresh_token: "x" }))).toBe(true);
    expect(isRefreshTokenGrant("grant_type=refresh_token&refresh_token=x")).toBe(true);
    expect(isRefreshTokenGrant(new URLSearchParams({ grant_type: "refresh_token", refresh_token: "x" }))).toBe(true);
  });

  it("ignores other grants and bodies", () => {
    expect(isRefreshTokenGrant(new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer" }))).toBe(false);
    expect(isRefreshTokenGrant(JSON.stringify({ messages: [{ role: "user", content: "refresh_token" }] }))).toBe(false);
    expect(isRefreshTokenGrant(undefined)).toBe(false);
  });
});

describe("proxyAwareFetch guard", () => {
  it("throws before any network call when the flag is set", async () => {
    process.env.NINEROUTER_READONLY_OAUTH = "1";
    await expect(proxyAwareFetch("https://auth.example.invalid/oauth/token", {
      method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "x" }),
    })).rejects.toThrow(/OAuth refresh blocked/);
  });

  it("global fetch is guarded too (all refresh paths use it)", async () => {
    process.env.NINEROUTER_READONLY_OAUTH = "1";
    await expect(fetch("https://auth.example.invalid/token", {
      method: "POST", body: JSON.stringify({ grant_type: "refresh_token", refresh_token: "x" }),
    })).rejects.toThrow(/OAuth refresh blocked/);
  });
});
