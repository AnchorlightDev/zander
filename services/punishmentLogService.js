/**
 * services/punishmentLogService.js
 *
 * The /punishments list: in-game punishments (LiteBans, on its own MySQL
 * server) and Discord and website punishments (discord_punishments) as one
 * list, newest first.
 */

import db, { punishmentsDb } from "../controllers/databaseController.js";

export const PUNISHMENT_TYPES = ["ban", "mute", "kick", "warning"];
export const PUNISHMENT_SOURCES = ["game", "discord", "web"];
export const PUNISHMENT_STATUSES = ["active", "expired", "lifted"];

// A search this broad is not going to be read name by name.
const MAX_MATCHED_PLAYERS = 500;

const LITEBANS_TABLES = {
  ban: "litebans_bans",
  mute: "litebans_mutes",
  kick: "litebans_kicks",
  warning: "litebans_warnings",
};

const DISCORD_TYPES = {
  ban: ["TEMP_BAN", "PERM_BAN"],
  mute: ["TEMP_MUTE", "PERM_MUTE"],
  kick: ["DISCORD_KICK"],
  warning: ["WARN"],
};

// LiteBans clears `active` both when staff lift a punishment and when it runs
// out. It names the remover "#expired" in the second case. The one `?` is the
// current time in unix milliseconds; `until` is 0 or less when permanent.
const LITEBANS_STATUS = `
  CASE
    WHEN type = 'kick' THEN 'none'
    WHEN active = 1 THEN IF(ended, 'expired', 'active')
    WHEN removed_by_uuid LIKE '#expired%' OR (removed_by_uuid IS NULL AND ended) THEN 'expired'
    ELSE 'lifted'
  END`;

const DISCORD_STATUS = `
  CASE
    WHEN dp.type = 'DISCORD_KICK' THEN 'none'
    WHEN dp.status IN ('LIFTED', 'APPEALED') THEN 'lifted'
    WHEN dp.status = 'EXPIRED' OR dp.expires_at <= UTC_TIMESTAMP() THEN 'expired'
    ELSE 'active'
  END`;

function query(pool, sql, params = []) {
  return new Promise((resolve, reject) => {
    pool.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

const marks = (list) => list.map(() => "?").join(", ");
const plainUuid = (uuid) => String(uuid || "").replace(/-/g, "").toLowerCase();
const isUuid = (value) => /^[0-9a-f]{32}$/.test(plainUuid(value));
const likePattern = (text) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/** Read the page's filters from a query string, dropping anything unknown. */
export function parsePunishmentFilters(input = {}) {
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const oneOf = (value, allowed) => (allowed.includes(text(value)) ? text(value) : "");
  return {
    player: text(input.player).slice(0, 100),
    type: oneOf(input.type, PUNISHMENT_TYPES),
    source: oneOf(input.source, PUNISHMENT_SOURCES),
    status: oneOf(input.status, PUNISHMENT_STATUSES),
  };
}

/** Website accounts matching a player search, by part of a name or whole UUID. */
async function findPlayers(player) {
  return query(
    db,
    `SELECT userId, uuid, discordId FROM users
      WHERE username LIKE ? OR REPLACE(uuid, '-', '') = ?
      ORDER BY (LOWER(username) = LOWER(?)) DESC, userId ASC
      LIMIT ${MAX_MATCHED_PLAYERS}`,
    [likePattern(player), plainUuid(player), player]
  );
}

function litebansSource({ type, status, player }, players, now) {
  const types = type ? [type] : PUNISHMENT_TYPES;
  const union = types
    .map((name) =>
      name === "kick"
        ? `SELECT id, uuid, reason, banned_by_uuid, time, 0 AS until, NULL AS removed_by_uuid,
                  NULL AS removed_by_reason, 0 AS active, 0 AS ended, 'kick' AS type
             FROM ${LITEBANS_TABLES.kick}`
        : `SELECT id, uuid, reason, banned_by_uuid, time, until, removed_by_uuid,
                  removed_by_reason, active, (until > 0 AND until <= ?) AS ended, '${name}' AS type
             FROM ${LITEBANS_TABLES[name]}`
    )
    .join(" UNION ALL ");
  const params = types.filter((name) => name !== "kick").map(() => now);

  const where = [];
  if (player) {
    const uuids = players.map((p) => plainUuid(p.uuid));
    if (isUuid(player)) uuids.push(plainUuid(player));
    if (!uuids.length) return null;
    where.push(`REPLACE(uuid, '-', '') IN (${marks(uuids)})`);
    params.push(...uuids);
  }
  if (status) {
    where.push("status = ?");
    params.push(status);
  }

  const from = `FROM (SELECT p.*, ${LITEBANS_STATUS} AS status FROM (${union}) AS p) AS log
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;

  return {
    count: () => query(punishmentsDb, `SELECT COUNT(*) AS total ${from}`, params),
    rows: async (limit) => {
      const rows = await query(
        punishmentsDb,
        `SELECT id, uuid, reason, banned_by_uuid, time, until, removed_by_uuid, removed_by_reason, type, status
         ${from} ORDER BY time DESC, id DESC LIMIT ?`,
        [...params, limit]
      );
      return rows.map((row) => ({
        id: row.id,
        source: "game",
        type: row.type,
        status: row.status,
        reason: row.reason,
        date: new Date(Number(row.time)),
        expires: Number(row.until) > 0 ? new Date(Number(row.until)) : null,
        liftedReason: row.status === "lifted" ? row.removed_by_reason : null,
        playerUuid: row.uuid,
        staffUuid: row.banned_by_uuid,
        lifterUuid: row.status === "lifted" ? row.removed_by_uuid : null,
      }));
    },
  };
}

function discordSource({ type, source, status, player }, players) {
  const where = [];
  const params = [];

  if (source) where.push(source === "web" ? "dp.platform = 'WEB'" : "dp.platform <> 'WEB'");
  if (type) {
    where.push(`dp.type IN (${marks(DISCORD_TYPES[type])})`);
    params.push(...DISCORD_TYPES[type]);
  }
  if (status) {
    where.push(`${DISCORD_STATUS} = ?`);
    params.push(status);
  }
  if (player) {
    const matches = ["dp.target_discord_tag LIKE ?", "dp.target_discord_user_id = ?"];
    params.push(likePattern(player), player);
    if (players.length) {
      matches.push(`dp.target_player_id IN (${marks(players)})`);
      params.push(...players.map((p) => p.userId));
    }
    const discordIds = players.map((p) => p.discordId).filter(Boolean);
    if (discordIds.length) {
      matches.push(`dp.target_discord_user_id IN (${marks(discordIds)})`);
      params.push(...discordIds);
    }
    where.push(`(${matches.join(" OR ")})`);
  }

  const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";

  return {
    count: () => query(db, `SELECT COUNT(*) AS total FROM discord_punishments dp ${filter}`, params),
    rows: async (limit) => {
      const rows = await query(
        db,
        `SELECT dp.id, dp.type, dp.platform, dp.reason, dp.created_at, dp.expires_at, dp.status AS rawStatus,
                dp.target_discord_tag, dp.actor_name_snapshot, u.username, u.uuid, ${DISCORD_STATUS} AS status
           FROM discord_punishments dp
           LEFT JOIN users u ON u.userId = dp.target_player_id
           ${filter}
          ORDER BY dp.created_at DESC, dp.id DESC LIMIT ?`,
        [...params, limit]
      );
      return rows.map((row) => ({
        id: row.id,
        source: row.platform === "WEB" ? "web" : "discord",
        type: PUNISHMENT_TYPES.find((name) => DISCORD_TYPES[name].includes(row.type)),
        status: row.status,
        reason: row.reason,
        date: new Date(row.created_at),
        expires: row.expires_at ? new Date(row.expires_at) : null,
        liftedReason: row.rawStatus === "APPEALED" ? "Appeal accepted" : null,
        username: row.username || null,
        playerName: row.username || row.target_discord_tag || "Unknown",
        playerUuid: row.uuid || null,
        staffName: row.actor_name_snapshot || "Unknown",
      }));
    },
  };
}

/** Put website names on in-game rows, which only hold UUIDs. */
async function nameGameRows(rows) {
  const game = rows.filter((row) => row.source === "game");
  const uuids = [
    ...new Set(game.flatMap((row) => [row.playerUuid, row.staffUuid, row.lifterUuid]).filter(isUuid).map(plainUuid)),
  ];
  const users = uuids.length
    ? await query(db, `SELECT uuid, username FROM users WHERE REPLACE(uuid, '-', '') IN (${marks(uuids)})`, uuids)
    : [];
  const names = new Map(users.map((user) => [plainUuid(user.uuid), user.username]));
  const staff = (uuid) => names.get(plainUuid(uuid)) || (isUuid(uuid) ? uuid : "Console");

  for (const row of game) {
    row.username = names.get(plainUuid(row.playerUuid)) || null;
    row.playerName = row.username || (isUuid(row.playerUuid) ? row.playerUuid : "Unknown");
    row.staffName = staff(row.staffUuid);
    row.lifterName = row.lifterUuid ? staff(row.lifterUuid) : null;
  }
}

/**
 * One page of punishments. The two databases are read separately, so one being
 * down still leaves the other's rows; `failed` names what is missing.
 *
 * @returns {Promise<{ punishments: object[], failed: ("game"|"discord")[], pagination: object }>}
 */
export async function getPunishmentLog(filters, { page = 1, limit = 25, now = Date.now() } = {}) {
  const failed = [];
  const attempt = async (name, work) => {
    try {
      return await work();
    } catch (error) {
      console.error(`[punishments] Could not load ${name} punishments:`, error);
      failed.push(name);
      return null;
    }
  };

  const wantsGame = !filters.source || filters.source === "game";
  const wantsDiscord = filters.source !== "game";
  const players = filters.player ? await findPlayers(filters.player) : [];

  const sources = [
    wantsGame && { name: "game", ...litebansSource(filters, players, now) },
    wantsDiscord && { name: "discord", ...discordSource(filters, players) },
  ].filter((source) => source && source.count);

  const counts = await Promise.all(sources.map((source) => attempt(source.name, source.count)));
  const total = counts.reduce((sum, rows) => sum + Number(rows?.[0]?.total || 0), 0);
  const totalPages = Math.max(Math.ceil(total / limit), 1);
  const currentPage = Math.min(Math.max(page, 1), totalPages);

  // Any of the first `end` rows could come from either database, so read that
  // many from each and keep the slice for this page.
  const end = currentPage * limit;
  const lists = await Promise.all(
    sources.map((source, i) => (Number(counts[i]?.[0]?.total) ? attempt(source.name, () => source.rows(end)) : []))
  );
  const punishments = lists
    .flatMap((rows) => rows || [])
    .sort((a, b) => b.date - a.date)
    .slice(end - limit, end);
  await nameGameRows(punishments);

  return {
    punishments,
    failed,
    pagination: { total, totalPages, currentPage, hasPrev: currentPage > 1, hasNext: currentPage < totalPages },
  };
}
