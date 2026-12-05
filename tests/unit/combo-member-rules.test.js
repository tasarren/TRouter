import { afterEach, describe, expect, it, vi } from "vitest";
import { handleComboChat, resetFallbackSticky } from "../../open-sse/services/combo.js";
import { applyThinking } from "../../open-sse/translator/concerns/thinkingUnified.js";
import { anchorClaudeCache } from "../../open-sse/translator/formats/claude.js";

const body = { messages: [{ role: "user", content: "Hello" }] };
const ok = () => Response.json({ choices: [{ message: { content: "Hi" } }] });
const fail = (status, message, headers = {}) => Response.json({ error: { message } }, { status, headers });
const log = () => ({ info: vi.fn(), warn: vi.fn() });

function run(models, handleSingleModel, logger = log(), fallbackKey = "s1") {
  return handleComboChat({ body, models, handleSingleModel, log: logger, comboName: "Senior", comboStrategy: "fallback", fallbackKey });
}

describe("combo fallback stickiness", () => {
  afterEach(() => { resetFallbackSticky(); vi.useRealTimers(); });

  it("keeps the session on the member that served after a failure, until the cooldown ends", async () => {
    const models = ["nan/deepseek-v4-pro", "cx/gpt-6.2-sol[1m]"];
    const first = vi.fn()
      .mockResolvedValueOnce(fail(402, "insufficient_balance"))
      .mockResolvedValue(ok());
    const logger = log();
    await run(models, first, logger);
    expect(first.mock.calls.map((c) => c[1])).toEqual(models);
    expect(logger.info).toHaveBeenCalledWith("COMBO", "Senior -> cx/gpt-6.2-sol[1m]");

    const second = vi.fn().mockResolvedValue(ok());
    await run(models, second);
    expect(second.mock.calls.map((c) => c[1])).toEqual(["cx/gpt-6.2-sol[1m]"]);

    // Another session is not affected.
    const other = vi.fn().mockResolvedValue(ok());
    await run(models, other, log(), "s2");
    expect(other.mock.calls.map((c) => c[1])).toEqual(["nan/deepseek-v4-pro"]);
  });

  it("returns to the first member after the retry-after window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const models = ["cc/claude-opus-5-5[1m]", "cx/gpt-6.2-sol[1m]"];
    await run(models, vi.fn()
      .mockResolvedValueOnce(fail(503, "busy", { "retry-after": "300" }))
      .mockResolvedValue(ok()));

    vi.setSystemTime(Date.now() + 200_000);
    const during = vi.fn().mockResolvedValue(ok());
    await run(models, during);
    expect(during.mock.calls[0][1]).toBe("cx/gpt-6.2-sol[1m]");

    vi.setSystemTime(Date.now() + 200_000);
    const after = vi.fn().mockResolvedValue(ok());
    await run(models, after);
    expect(after.mock.calls[0][1]).toBe("cc/claude-opus-5-5[1m]");
  });

  it("does not stick without a session key or under round-robin", async () => {
    const models = ["nan/a", "nan/b"];
    await run(models, vi.fn().mockResolvedValueOnce(fail(429, "rate limit")).mockResolvedValue(ok()), log(), null);
    const next = vi.fn().mockResolvedValue(ok());
    await run(models, next, log(), null);
    expect(next.mock.calls[0][1]).toBe("nan/a");
  });
});

describe("effort clamp", () => {
  const effort = (provider, model, level) => {
    const b = { model, messages: [{ role: "user", content: "x" }], reasoning_effort: level };
    applyThinking("openai", model, b, provider);
    return b;
  };

  it("clamps a level above the model range to its top level", () => {
    expect(effort("nan", "qwen4-35b-a3b", "xhigh")).toEqual(effort("nan", "qwen4-35b-a3b", "high"));
    expect(effort("nan", "glm5.3-flash", "max").reasoning_effort).toBe("xhigh");
  });

  it("leaves levels inside the range to the format mapping", () => {
    expect(effort("nan", "glm5.3-flash", "medium").reasoning_effort).toBe("medium");
  });
});

describe("per-request Claude cache TTL", () => {
  const passthrough = () => ({
    messages: [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "text", text: "yo" }] },
      { role: "user", content: [{ type: "text", text: "again" }] },
    ],
  });

  it("anchors conversation breakpoints with the TTL passed in", () => {
    expect(anchorClaudeCache(passthrough(), "1h").messages[1].content[0].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(anchorClaudeCache(passthrough()).messages[1].content[0].cache_control).toEqual({ type: "ephemeral" });
  });
});
