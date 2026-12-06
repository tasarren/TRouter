// Usage metrics as real columns: cache read/write and reasoning tokens (backfilled
// from the tokens JSON), plus latency and upstream status code (new rows only).
// Columns are added here because versioned migrations run before the additive sync.
const COLUMNS = {
  cachedTokens: "INTEGER DEFAULT 0",
  cacheWriteTokens: "INTEGER DEFAULT 0",
  reasoningTokens: "INTEGER DEFAULT 0",
  ttftMs: "INTEGER",
  latencyMs: "INTEGER",
  statusCode: "INTEGER",
};

export default {
  version: 2,
  name: "usage-metrics",
  up(db) {
    const existing = new Set(db.all("PRAGMA table_info(usageHistory)").map((r) => r.name));
    if (!existing.size) return; // fresh DB: 001 created the table with these columns
    for (const [name, def] of Object.entries(COLUMNS)) {
      if (!existing.has(name)) db.exec(`ALTER TABLE usageHistory ADD COLUMN ${name} ${def}`);
    }
    db.exec(`UPDATE usageHistory SET
      cachedTokens = COALESCE(NULLIF(json_extract(tokens, '$.cached_tokens'), 0), json_extract(tokens, '$.cache_read_input_tokens'), 0),
      cacheWriteTokens = COALESCE(json_extract(tokens, '$.cache_creation_input_tokens'), 0),
      reasoningTokens = COALESCE(json_extract(tokens, '$.reasoning_tokens'), 0)
      WHERE json_valid(tokens)`);
  },
};
