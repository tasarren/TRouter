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
