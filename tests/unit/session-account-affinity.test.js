// Session affinity: one conversation keeps its account under round-robin, so the
// per-account upstream prompt cache stays warm. Falls back when the account is locked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;
let auth;
let sessions;

const convo = (user) => ({ messages: [{ role: "system", content: "sys" }, { role: "user", content: user }] });

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-affinity-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  auth = await import("@/sse/services/auth.js");
  sessions = await import("open-sse/utils/sessionManager.js");
  await db.updateSettings({ providerStrategies: { claude: { fallbackStrategy: "round-robin", stickyRoundRobinLimit: 1 } } });
  for (const name of ["A", "B", "C"]) {
    await db.createProviderConnection({ provider: "claude", authType: "apikey", name, apiKey: `k-${name}`, isActive: true });
  }
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("session account affinity", () => {
  it("keys by client session id first, else by model + first system + first user", () => {
    expect(sessions.sessionAffinityKey({ "x-session-id": "abc" }, convo("hi"), "m")).toBe("s:abc");
    const a = sessions.sessionAffinityKey({}, convo("hi"), "m");
    const grown = { messages: [...convo("hi").messages, { role: "assistant", content: "yo" }, { role: "user", content: "next" }] };
    expect(sessions.sessionAffinityKey({}, grown, "m")).toBe(a);
    expect(sessions.sessionAffinityKey({}, convo("other"), "m")).not.toBe(a);
    expect(sessions.sessionAffinityKey({}, convo("hi"), "m2")).not.toBe(a);
    expect(sessions.sessionAffinityKey({}, { messages: [] }, "m")).toBeNull();
  });

  it("without a session key, round-robin limit 1 rotates accounts", async () => {
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await auth.getProviderCredentials("claude", null, "m")).connectionId);
    expect(new Set(ids).size).toBe(3);
  });

  it("with a session key, the same account serves every request; others keep rotating", async () => {
    const first = (await auth.getProviderCredentials("claude", null, "m", { sessionKey: "s:one" })).connectionId;
    for (let i = 0; i < 4; i++) {
      await auth.getProviderCredentials("claude", null, "m"); // other traffic moves the global rotation
      expect((await auth.getProviderCredentials("claude", null, "m", { sessionKey: "s:one" })).connectionId).toBe(first);
    }
  });

  it("falls back when the pinned account is excluded, then sticks to the new one", async () => {
    const first = (await auth.getProviderCredentials("claude", null, "m", { sessionKey: "s:two" })).connectionId;
    const second = (await auth.getProviderCredentials("claude", new Set([first]), "m", { sessionKey: "s:two" })).connectionId;
    expect(second).not.toBe(first);
    expect((await auth.getProviderCredentials("claude", null, "m", { sessionKey: "s:two" })).connectionId).toBe(second);
  });
});
