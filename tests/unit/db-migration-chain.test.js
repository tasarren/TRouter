// Verify schema migration chain runs correctly across versions.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
const originalDataDir = process.env.DATA_DIR;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-mig-"));
  process.env.DATA_DIR = tempDir;
  // Reset global singleton so each test gets fresh adapter pointed at tempDir
  delete global._dbAdapter;
  vi.resetModules();
});

afterEach(() => {
  // Close adapter to release file handles before rm
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("Schema migrations", () => {
  it("fresh DB → applies migrations & stamps schemaVersion", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const { latestVersion } = await import("@/lib/db/migrations/index.js");
    const db = await getAdapter();
    const row = db.get(`SELECT value FROM _meta WHERE key='schemaVersion'`);
    expect(parseInt(row.value, 10)).toBe(latestVersion());

    const tables = db.all(`SELECT name FROM sqlite_master WHERE type='table'`).map(t => t.name);
    expect(tables).toEqual(expect.arrayContaining([
      "_meta", "settings", "providerConnections", "providerNodes",
      "proxyPools", "apiKeys", "combos", "kv", "usageHistory", "usageDaily", "requestDetails",
    ]));
  });

  it("existing DB at older schemaVersion → re-applies pending migrations on restart", async () => {
    // 1st boot
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    db.run(`INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, ['{"foo":"bar"}']);
    db.run(`UPDATE _meta SET value = '0' WHERE key = 'schemaVersion'`);
    db.close?.();

    // 2nd boot: full reset to simulate process restart
    delete global._dbAdapter;
    vi.resetModules();
    const { getAdapter: getAdapter2 } = await import("@/lib/db/driver.js");
    const { latestVersion } = await import("@/lib/db/migrations/index.js");
    const db2 = await getAdapter2();
    const row = db2.get(`SELECT value FROM _meta WHERE key='schemaVersion'`);
    expect(parseInt(row.value, 10)).toBe(latestVersion());

    const settings = db2.get(`SELECT data FROM settings WHERE id=1`);
    expect(JSON.parse(settings.data)).toEqual({ foo: "bar" });
  });

  async function seedUsageHistory(version, brokenIndex = false) {
    const { DATA_FILE, ensureDirs } = await import("@/lib/db/paths.js");
    const { TABLES, buildCreateTableSql } = await import("@/lib/db/schema.js");
    const { default: initSqlJs } = await import("sql.js");
    const { Database } = await initSqlJs();
    ensureDirs();
    const fixture = new Database();
    try {
      const { externalEventId: _newColumn, ...oldColumns } = TABLES.usageHistory.columns;
      fixture.exec(buildCreateTableSql("usageHistory", { columns: oldColumns }));
      fixture.run(`INSERT INTO usageHistory(timestamp, model, promptTokens) VALUES('2026-01-01T10:00:00.000Z', 'old', 12)`);
      if (version) {
        fixture.exec(buildCreateTableSql("_meta", TABLES._meta));
        fixture.run(`INSERT INTO _meta(key, value) VALUES('schemaVersion', ?)`, [String(version)]);
      }
      if (brokenIndex) fixture.exec(`CREATE INDEX idx_uh_external_event ON usageHistory(model)`);
      fs.writeFileSync(DATA_FILE, fixture.export());
    } finally {
      fixture.close();
    }
  }

  it.each([0, 2])("keeps existing usage and accepts routed writes after upgrading schema %i", async (version) => {
    await seedUsageHistory(version);
    const { getAdapter } = await import("@/lib/db/driver.js");
    const { saveRequestUsage } = await import("@/lib/db/repos/usageRepo.js");
    const db = await getAdapter();
    await saveRequestUsage({ provider: "codex", model: "new", tokens: { input_tokens: 17 } });
    expect(db.all(`SELECT model, promptTokens, externalEventId FROM usageHistory ORDER BY id`)).toEqual([
      { model: "old", promptTokens: 12, externalEventId: null },
      { model: "new", promptTokens: 17, externalEventId: null },
    ]);
    expect(db.all(`PRAGMA index_list(usageHistory)`)).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "idx_uh_external_event", unique: 1 }),
    ]));
  });

  it("rejects startup when an incompatible index blocks usage event deduplication", async () => {
    await seedUsageHistory(2, true);
    const { getAdapter } = await import("@/lib/db/driver.js");
    await expect(getAdapter()).rejects.toThrow(/ON CONFLICT clause does not match/);
  });

  it("fresh DB + legacy db.json → imports data automatically", async () => {
    // Simulate user upgrading: place legacy JSON in DATA_DIR before first boot
    const legacy = {
      settings: { foo: "legacy-value" },
      apiKeys: [{ id: "k1", key: "abc", name: "test", createdAt: new Date().toISOString() }],
      modelAliases: { "gpt-4": "gpt-4-turbo" },
    };
    fs.writeFileSync(path.join(tempDir, "db.json"), JSON.stringify(legacy));

    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();

    const settings = db.get(`SELECT data FROM settings WHERE id=1`);
    expect(JSON.parse(settings.data)).toEqual({ foo: "legacy-value" });

    const keys = db.all(`SELECT * FROM apiKeys`);
    expect(keys).toHaveLength(1);
    expect(keys[0].key).toBe("abc");

    const aliases = db.all(`SELECT * FROM kv WHERE scope='modelAliases'`);
    expect(aliases).toHaveLength(1);
  });

  it("auto-sync re-creates missing index when DB lacks it", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    db.exec(`DROP INDEX IF EXISTS idx_pn_type`);
    expect(db.all(`PRAGMA index_list(providerNodes)`).map(i => i.name)).not.toContain("idx_pn_type");
    db.close?.();

    delete global._dbAdapter;
    vi.resetModules();
    const { getAdapter: getAdapter2 } = await import("@/lib/db/driver.js");
    const db2 = await getAdapter2();
    const idx = db2.all(`PRAGMA index_list(providerNodes)`).map(i => i.name);
    expect(idx).toContain("idx_pn_type");
  });
});

describe("Google AI Ultra pilot rename", () => {
  it("moves old google-ai-plan rows and daily rollups under antigravity on boot", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    let db = await getAdapter();
    db.run(`INSERT INTO usageHistory(timestamp, provider, model, connectionId, promptTokens, completionTokens, meta, externalEventId) VALUES
      ('2026-12-16T18:00:00Z','google-ai-plan','gemini-4-neon',NULL,10,1,'{"source":"opencode"}','old-1'),
      ('2026-12-16T19:00:00Z','antigravity','gemini-4-neon','agy-1',5,1,'{"source":"opencode","channel":"google-ai-plan"}','new-1')`);
    db.run(`INSERT INTO usageDaily(dateKey, data) VALUES('2026-12-16', ?) ON CONFLICT(dateKey) DO UPDATE SET data = excluded.data`, [JSON.stringify({
      requests: 2, byProvider: { "google-ai-plan": { requests: 1, promptTokens: 10 }, antigravity: { requests: 1, promptTokens: 5 } },
      byModel: { "gemini-4-neon|google-ai-plan": { requests: 1, promptTokens: 10, provider: "google-ai-plan" } },
    })]);
    // Boot twice more on the same file: the rename runs once and is idempotent.
    for (let i = 0; i < 2; i++) {
      db.close();
      delete global._dbAdapter;
      vi.resetModules();
      db = await (await import("@/lib/db/driver.js")).getAdapter();
    }
    expect(db.all(`SELECT provider, connectionId, json_extract(meta, '$.channel') AS channel FROM usageHistory WHERE externalEventId = 'old-1'`).map((r) => ({ ...r })))
      .toEqual([{ provider: "antigravity", connectionId: "agy-1", channel: "google-ai-plan" }]);
    const day = JSON.parse(db.get(`SELECT data FROM usageDaily WHERE dateKey = '2026-12-16'`).data);
    expect(Object.keys(day.byProvider)).toEqual(["antigravity"]);
    expect(day.byProvider.antigravity).toMatchObject({ requests: 2, promptTokens: 15 });
    expect(day.byModel).toEqual({ "gemini-4-neon|antigravity": { requests: 1, promptTokens: 10, provider: "antigravity" } });
  });
});
