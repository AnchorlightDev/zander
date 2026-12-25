/**
 * In-game side of the notification bell. The proxy polls for new notifications
 * to show players who are online, and backs the /alerts command.
 */
import db from "./databaseController.js";
import { FORUM_MENTION_NOTIFICATION, FORUM_REPLY_NOTIFICATION } from "../lib/forums/forumReplyUrl.mjs";

const PAGE_SIZE = 5;
const MAX_PENDING = 200;

/** Setting name used by the website and /alerts -> its column. */
const SETTING_COLUMNS = {
  inGame: "inGame",
  tickets: "inGameTickets",
  forums: "inGameForums",
  events: "inGameEvents",
};
export const NOTIFICATION_SETTINGS = Object.keys(SETTING_COLUMNS);

function query(sql, params) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, results) => (error ? reject(error) : resolve(results)));
  });
}

const placeholders = (values) => values.map(() => "?").join(",");

/** Settings from a row; a person with no saved row (all null) gets everything. */
function readSettings(row = {}) {
  return Object.fromEntries(
    Object.entries(SETTING_COLUMNS).map(([name, column]) => [name, row[column] == null || Boolean(row[column])])
  );
}

function isWanted(row) {
  const settings = readSettings(row);
  if (!settings.inGame) return false;
  if (row.ticketId) return settings.tickets;
  if ([FORUM_REPLY_NOTIFICATION, FORUM_MENTION_NOTIFICATION].includes(row.notificationType)) return settings.forums;
  if (row.notificationType === "event_reminder") return settings.events;
  return true;
}

export async function getNotificationSettings(userId) {
  const [row] = await query("SELECT * FROM notificationSettings WHERE userId = ?", [userId]);
  return readSettings(row);
}

/** Save the given settings ({ tickets: false, ... }), leaving the others as they are. */
export async function saveNotificationSettings(userId, changes) {
  const names = NOTIFICATION_SETTINGS.filter((name) => typeof changes[name] === "boolean");
  if (!names.length) return;
  const columns = names.map((name) => SETTING_COLUMNS[name]);
  await query(
    `INSERT INTO notificationSettings (userId, ${columns.join(", ")}) VALUES (?, ${placeholders(columns)})
     ON DUPLICATE KEY UPDATE ${columns.map((column) => `${column} = VALUES(${column})`).join(", ")}`,
    [userId, ...names.map((name) => changes[name])]
  );
}

/**
 * Unread notifications the given online players have not been told about yet.
 * Each is handed out once. Ones a player has turned off are used up too, so
 * turning them back on does not bring a backlog.
 *
 * @param {string[]} uuids
 * @returns {Promise<Array<{uuid: string, title: string}>>} oldest first
 */
export async function takePendingInGame(uuids) {
  if (!uuids.length) return [];
  const rows = await query(
    `SELECT n.notificationId, n.ticketId, n.notificationType, n.title, u.uuid,
            s.inGame, s.inGameTickets, s.inGameForums, s.inGameEvents
     FROM userNotifications n
     JOIN users u ON u.userId = n.userId
     LEFT JOIN notificationSettings s ON s.userId = n.userId
     WHERE u.uuid IN (${placeholders(uuids)}) AND n.isRead = 0 AND n.inGameSentAt IS NULL
     ORDER BY n.notificationId
     LIMIT ${MAX_PENDING}`,
    uuids
  );
  if (!rows.length) return [];

  await query(
    `UPDATE userNotifications SET inGameSentAt = NOW(3) WHERE notificationId IN (${placeholders(rows)})`,
    rows.map((row) => row.notificationId)
  );
  return rows.filter(isWanted).map(({ uuid, title }) => ({ uuid, title }));
}

/** One page of a player's notifications, newest first. Those shown are marked read. */
export async function viewNotifications(userId, requestedPage = 1) {
  const [{ total }] = await query("SELECT COUNT(*) AS total FROM userNotifications WHERE userId = ?", [userId]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.trunc(Number(requestedPage)) || 1), pages);

  const items = await query(
    `SELECT notificationId, title, message, isRead, TIMESTAMPDIFF(SECOND, createdAt, NOW()) AS ageSeconds
     FROM userNotifications WHERE userId = ?
     ORDER BY createdAt DESC, notificationId DESC
     LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
    [userId]
  );
  const unread = items.filter((item) => !item.isRead).map((item) => item.notificationId);
  if (unread.length) {
    await query(`UPDATE userNotifications SET isRead = 1 WHERE notificationId IN (${placeholders(unread)})`, unread);
  }
  return { total, page, pages, items };
}

/** @returns {Promise<number>} how many were removed */
export async function clearNotifications(userId) {
  const result = await query("DELETE FROM userNotifications WHERE userId = ?", [userId]);
  return result.affectedRows;
}
