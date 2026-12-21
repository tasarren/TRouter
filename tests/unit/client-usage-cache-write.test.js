import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}), saveRequestUsage: vi.fn(async () => {}),
}));

const { createSSETransformStreamWithLogger } = await import("../../open-sse/utils/stream.js");
const { translateNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
const { filterUsageForFormat, estimateUsage } = await import("../../open-sse/utils/usageTracking.js");
const { FORMATS } = await import("../../open-sse/translator/formats.js");

const raw = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 200, cache_creation_input_tokens: 30 };

describe("usage reported to OpenAI clients", () => {
  it("streams Claude cache writes as cache_write_tokens, without padding", async () => {
    const events = [
      { type: "message_start", message: { id: "m", model: "claude", usage: raw } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
    const text = await new Response(new Response(events).body
      .pipeThrough(createSSETransformStreamWithLogger(FORMATS.CLAUDE, FORMATS.OPENAI, "claude"))).text();
    const usages = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).usage).filter(Boolean);
    expect(usages.at(-1)).toMatchObject({
      prompt_tokens: 240, completion_tokens: 5, total_tokens: 245,
      prompt_tokens_details: { cached_tokens: 200, cache_write_tokens: 30 },
    });
  });

  it("keeps cache counts on non-streaming Claude responses", () => {
    const body = translateNonStreamingResponse({ id: "m", content: [{ type: "text", text: "OK" }], usage: raw }, FORMATS.CLAUDE, FORMATS.OPENAI);
    expect(filterUsageForFormat(body.usage, FORMATS.OPENAI)).toMatchObject({
      prompt_tokens: 240, total_tokens: 241, prompt_tokens_details: { cached_tokens: 200, cache_write_tokens: 30 },
    });
  });

  it("fills total_tokens and adds no cache details when there is no cache", () => {
    expect(filterUsageForFormat({ prompt_tokens: 7, completion_tokens: 3 }, FORMATS.OPENAI))
      .toEqual({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
  });

  it("does not pad estimates or leak OpenAI fields into Claude usage", () => {
    expect(estimateUsage({}, 4, FORMATS.OPENAI)).toMatchObject({ prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 });
    expect(filterUsageForFormat(raw, FORMATS.CLAUDE)).toEqual(raw);
  });
});
