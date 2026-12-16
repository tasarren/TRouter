import assert from "node:assert/strict";
import test from "node:test";
import { baseURL, projectModels, registerCatalog, sources } from "../src/catalog.ts";

test("credential destinations require HTTPS or explicit loopback HTTP", () => {
  assert.equal(baseURL("http://example.test/v1"), undefined);
  assert.equal(baseURL("http://localhost.example.test/v1"), undefined);
  assert.equal(baseURL("http://127.0.0.1/v1/"), "http://127.0.0.1/v1");
  assert.equal(baseURL("http://[::1]/v1"), "http://[::1]/v1");
  assert.equal(baseURL("https://example.test/v1"), "https://example.test/v1");
});

test("discovery does not supply an API key to a different configured base URL", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{ id: "model" }] }));
  for (const [destination, expected] of [["https://other.test/v1", undefined], ["https://router.test/v1/", "fixture-key"]]) {
    const draft = { settings: { baseURL: destination, apiKey: undefined as string | undefined } };
    delete draft.settings.apiKey;
    const ctx = { provider: { transform(run: (editor: unknown) => void) {
      run({ get: () => ({ models: new Map() }), update: (_id: string, update: (value: typeof draft) => void) => update(draft), models: { set() {} } });
    } } };
    await registerCatalog(ctx as Parameters<typeof registerCatalog>[0], sources({ providers: [{ id: "fixture", baseURL: "https://router.test/v1", apiKey: "fixture-key" }] }));
    assert.equal(draft.settings.baseURL, destination);
    assert.equal(draft.settings.apiKey, expected);
  }
});

test("discovers wire IDs and preserves TRouter capabilities, variants, and overrides", () => {
  const [model] = projectModels({ data: [{
    id: "cx/example[1m]", context_length: 1_000_000, max_completion_tokens: 128_000,
    thinking_levels: ["none", "high", "high"], capabilities: { vision: true, thinkingCanDisable: false },
  }] }, "local" as Parameters<typeof projectModels>[1], {
    "cx/example[1m]": { limit: { output: 100_000 } },
    "cx/*": { limit: { context: 872_000, output: 110_000 } },
  });
  assert.equal(model.modelID, "cx/example[1m]");
  assert.deepEqual(model.capabilities.input, ["text", "image"]);
  assert.deepEqual(model.variants, [{ id: "high", settings: { reasoningEffort: "high" } }]);
  assert.equal(model.limit.context, 872_000);
  assert.equal(model.limit.output, 100_000);
});
