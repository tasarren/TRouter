import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/localDb", () => ({ getSettings: vi.fn(), getProviderConnections: vi.fn() }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: vi.fn() }));
vi.mock("@/app/api/usage/[connectionId]/route.js", () => ({ refreshAndUpdateCredentials: vi.fn() }));
vi.mock("@/lib/db/repos/notificationsRepo.js", () => ({ addNotification: vi.fn() }));
vi.mock("@/lib/db/repos/leaseRepo.js", () => ({ acquireLease: vi.fn() }));

const { shouldSpend, isAutoUsableClaudeGrant } = await import("../../src/shared/services/autoResets.js");
const { setResetFill, wantsResetFill } = await import("../../open-sse/services/quotaSnapshot.js");

const now = Date.parse("2026-12-15T12:00:00Z");
const full = { id: "nov-full", label: "One full limit reset (November 2026)", usableNow: true, resetsLeft: 1, clears: ["five_hour", "seven_day"], type: "full" };
const fable = { id: "launch-2610-fable-6mo", label: "New model launch: one more Fable reset", usableNow: true, resetsLeft: 1, clears: ["five_hour", "seven_day_overage_included"], type: "full" };

describe("auto-use resets", () => {
  it("spends at ≥98% or 15 min before expiry with some use, else waits", () => {
    expect(shouldSpend({ used: 0.98, expiresAt: now + 86400e3, now })).toBe("limit");
    expect(shouldSpend({ used: 0.5, expiresAt: now + 14 * 60e3, now })).toBe("expiry");
    expect(shouldSpend({ used: 0, expiresAt: now + 14 * 60e3, now })).toBe(false);
    expect(shouldSpend({ used: 0.9, expiresAt: now + 3600e3, now })).toBe(false);
    expect(shouldSpend({ used: null, expiresAt: now, now })).toBe(false);
  });

  it("skips Fable and model-scoped grants unless opted in", () => {
    expect(isAutoUsableClaudeGrant(full)).toBe(true);
    expect(isAutoUsableClaudeGrant(fable)).toBe(false);
    expect(isAutoUsableClaudeGrant(fable, true)).toBe(true);
    expect(isAutoUsableClaudeGrant({ ...full, label: "Opus reset", clears: ["seven_day_opus"] })).toBe(false);
    expect(isAutoUsableClaudeGrant({ ...full, usableNow: false })).toBe(false);
  });

  it("fills only within 24 h of expiry", () => {
    setResetFill("a", now + 23 * 3600e3);
    setResetFill("b", now + 25 * 3600e3);
    expect(wantsResetFill("a", now)).toBe(true);
    expect(wantsResetFill("b", now)).toBe(false);
    setResetFill("a", null);
    expect(wantsResetFill("a", now)).toBe(false);
  });
});
