import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

const READ_RETENTION_MS = 30 * 24 * 3600 * 1000;
const LIST_LIMIT = 200;

/**
 * Add a notification. `dedupeKey` makes the insert idempotent (several processes or a
 * replayed event write it once). Returns true when a new row was stored.
 */
export async function addNotification({ kind, connectionId = null, title, body = "", data = null, dedupeKey = null }) {
  return writeNotification(await getAdapter(), { kind, connectionId, title, body, data, dedupeKey });
}

export function writeNotification(db, { kind, connectionId, title, body, data, dedupeKey }) {
  const { changes } = db.run(
    `INSERT INTO notifications(createdAt, kind, connectionId, title, body, data, dedupeKey) VALUES(?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(dedupeKey) DO NOTHING`,
    [new Date().toISOString(), kind, connectionId, title, body, data ? stringifyJson(data) : null, dedupeKey]
  );
  return changes > 0;
}

/** Unread first, newest first. Also drops read rows older than 30 days. */
export async function listNotifications() {
  const db = await getAdapter();
  db.run(`DELETE FROM notifications WHERE readAt IS NOT NULL AND readAt < ?`, [new Date(Date.now() - READ_RETENTION_MS).toISOString()]);
  const rows = db.all(
    `SELECT id, createdAt, kind, connectionId, title, body, data, readAt FROM notifications
     ORDER BY readAt IS NOT NULL, createdAt DESC LIMIT ?`,
    [LIST_LIMIT]
  );
  const unread = db.get(`SELECT COUNT(*) AS c FROM notifications WHERE readAt IS NULL`)?.c || 0;
  return { unread, items: rows.map((r) => ({ ...r, data: parseJson(r.data, null) })) };
}

/** Mark ids read, or all unread when `ids` is "all". */
export async function markNotificationsRead(ids) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  if (ids === "all") {
    db.run(`UPDATE notifications SET readAt = ? WHERE readAt IS NULL`, [now]);
    return;
  }
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger);
  if (!list.length) return;
  db.run(`UPDATE notifications SET readAt = ? WHERE readAt IS NULL AND id IN (${list.map(() => "?").join(",")})`, [now, ...list]);
}
