/**
 * controllers/voteController.js
 *
 * Server list votes: the sites and rewards staff set up, the votes game servers
 * report, and handing out rewards. A reward waits in voteRewardDeliveries until
 * the player is on the right server, then goes to that server through
 * executorTasks. The rules are in lib/votes.mjs.
 */
import { createRequire } from "module";
import { prisma, withPoolTransaction } from "./databaseController.js";
import { resolveCommandTemplate } from "./webstoreController.js";
import { ANY_SERVER, startOfMonth, temporaryRankCommand } from "../lib/votes.mjs";

const require = createRequire(import.meta.url);
const features = require("../lib/config/features.cjs");

/** Time for a player to finish joining before commands such as /give run. */
const JOIN_DELAY_MS = 3000;
const MAX_PER_DELIVERY = 100;

// ── Sites and rewards ───────────────────────────────────────────────────────

export const listVoteSites = () => prisma.voteSites.findMany({ orderBy: [{ position: "asc" }, { name: "asc" }] });
export const createVoteSite = (data) => prisma.voteSites.create({ data });
export const updateVoteSite = (siteId, data) => prisma.voteSites.update({ where: { siteId }, data });
export const deleteVoteSite = (siteId) => prisma.voteSites.deleteMany({ where: { siteId } });

export const listVoteRewards = () => prisma.voteRewards.findMany({ orderBy: { rewardId: "asc" } });
export const createVoteReward = (data) => prisma.voteRewards.create({ data });
export const deleteVoteReward = (rewardId) => prisma.voteRewards.deleteMany({ where: { rewardId } });

/** The servers a reward can run on, as { slug, name }. */
export async function listRewardServers() {
  const servers = await prisma.servers.findMany({
    where: { velocityName: { not: null } },
    select: { displayName: true, velocityName: true },
    orderBy: { position: "asc" },
  });
  return servers.map((server) => ({ slug: server.velocityName, name: server.displayName || server.velocityName }));
}

// ── Votes ───────────────────────────────────────────────────────────────────

/**
 * Save a vote from parseVote() and the rewards it earns.
 * @returns {Promise<"counted" | "duplicate" | "unknown-site">}
 */
export async function recordVote({ username, serviceName, votedAt, dedupeKey }) {
  try {
    return await withPoolTransaction(async (q) => {
      const [site] = await q(`SELECT name FROM voteSites WHERE serviceName = ?`, [serviceName]);
      const { insertId } = await q(
        `INSERT INTO serverListVotes (dedupeKey, username, serviceName, counted, votedAt) VALUES (?, ?, ?, ?, ?)`,
        [dedupeKey, username, serviceName, Boolean(site), votedAt]
      );
      if (!site) return "unknown-site";

      // Voting sites pass on the name as typed; commands get its real spelling.
      const [user] = await q(`SELECT username FROM users WHERE username = ? LIMIT 1`, [username]);
      const values = { username: user?.username ?? username, site: site.name };
      for (const reward of await q(`SELECT serverSlug, command FROM voteRewards WHERE monthly = 0 ORDER BY rewardId`)) {
        await q(`INSERT INTO voteRewardDeliveries (voteId, username, serverSlug, command) VALUES (?, ?, ?, ?)`, [
          insertId,
          username,
          reward.serverSlug,
          resolveCommandTemplate(reward.command, values),
        ]);
      }
      return "counted";
    });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") return "duplicate";
    throw error;
  }
}

/**
 * Send a player's waiting rewards to the server they are on now.
 * @returns {Promise<number>} how many commands were sent; 0 when they are offline
 */
export function deliverVoteRewards(username) {
  return withPoolTransaction(async (q) => {
    // The one-day limit skips sessions left open by a proxy crash.
    const [session] = await q(
      `SELECT s.server FROM gameSessions s JOIN users u ON u.userId = s.userId
        WHERE u.username = ? AND s.sessionEnd IS NULL AND s.server IS NOT NULL
          AND s.sessionStart > NOW() - INTERVAL 1 DAY
        ORDER BY s.sessionId DESC LIMIT 1`,
      [username]
    );
    if (!session) return 0;

    const waiting = await q(
      `SELECT deliveryId, voteId, command FROM voteRewardDeliveries
        WHERE username = ? AND queuedAt IS NULL AND serverSlug IN (?, ?)
        ORDER BY deliveryId LIMIT ${MAX_PER_DELIVERY} FOR UPDATE`,
      [username, session.server, ANY_SERVER]
    );
    for (const { deliveryId, voteId, command } of waiting) {
      await q(
        `INSERT INTO executorTasks (slug, command, status, priority, metadata, createdAt, updatedAt)
         VALUES (?, ?, 'pending', 5, ?, NOW(), NOW())`,
        [session.server, command, JSON.stringify({ source: "vote", voteId })]
      );
      await q(`UPDATE voteRewardDeliveries SET queuedAt = NOW(3) WHERE deliveryId = ?`, [deliveryId]);
    }
    return waiting.length;
  });
}

/** Called when a player joins a server: hand over waiting rewards once they are in. */
export function deliverVoteRewardsAfterJoin(uuid) {
  if (!features.votes) return;
  setTimeout(async () => {
    try {
      const user = await prisma.users.findFirst({ where: { uuid }, select: { username: true } });
      if (user) await deliverVoteRewards(user.username);
    } catch (error) {
      // They stay waiting, and are tried again on the next join.
      console.error("[votes] Could not deliver rewards:", error.message);
    }
  }, JOIN_DELAY_MS).unref();
}

// ── Month end ───────────────────────────────────────────────────────────────

/**
 * Save a finished month's top voters and the prizes they earn. Everyone tied
 * for the most votes wins.
 * @param {ReturnType<import("../lib/votes.mjs").previousMonth>} month
 * @returns {Promise<{ username: string, total: number }[]>} the winners, or none when already done
 */
export async function closeVoteMonth({ key, start, end, prizeEnd }) {
  try {
    return await withPoolTransaction(async (q) => {
      const [done] = await q(`SELECT 1 FROM voteMonthlyWinners WHERE month = ? LIMIT 1`, [key]);
      if (done) return [];

      const totals = await q(
        `SELECT MIN(v.username) AS typed, MIN(u.username) AS registered,
                MIN(IF(u.is_placeholder = 0, u.uuid, NULL)) AS uuid, COUNT(DISTINCT v.voteId) AS total
           FROM serverListVotes v LEFT JOIN users u ON u.username = v.username
          WHERE v.counted = 1 AND v.votedAt >= ? AND v.votedAt < ?
          GROUP BY v.username ORDER BY total DESC, typed`,
        [start, end]
      );
      const winners = totals
        .filter((row) => Number(row.total) === Number(totals[0].total))
        .map((row) => ({ username: row.registered ?? row.typed, uuid: row.uuid, total: Number(row.total) }));
      const prizes = await q(`SELECT serverSlug, command, rankGroup FROM voteRewards WHERE monthly = 1 ORDER BY rewardId`);
      for (const { username, uuid, total } of winners) {
        await q(`INSERT INTO voteMonthlyWinners (month, username, total) VALUES (?, ?, ?)`, [key, username, total]);
        for (const prize of prizes) {
          if (prize.rankGroup) {
            // Works while they are offline, so it does not wait for them to join.
            await q(
              `INSERT INTO executorTasks (slug, command, status, priority, metadata, createdAt, updatedAt)
               VALUES (?, ?, 'pending', 5, ?, NOW(), NOW())`,
              [
                prize.serverSlug,
                temporaryRankCommand(uuid || username, prize.rankGroup, prizeEnd),
                JSON.stringify({ source: "vote", month: key, rankGroup: prize.rankGroup }),
              ]
            );
            continue;
          }
          await q(`INSERT INTO voteRewardDeliveries (username, serverSlug, command) VALUES (?, ?, ?)`, [
            username,
            prize.serverSlug,
            resolveCommandTemplate(prize.command, { username, votes: total, month: key }),
          ]);
        }
      }
      return winners;
    });
  } catch (error) {
    // Another copy of the app finished this month at the same moment.
    if (error?.code === "ER_DUP_ENTRY") return [];
    throw error;
  }
}

export const listMonthWinners = (month) => prisma.voteMonthlyWinners.findMany({ where: { month }, orderBy: { username: "asc" } });

/** Take the job of posting a month's winners. @returns {Promise<boolean>} false when it was already taken */
export async function claimWinnerAnnouncement(month) {
  const { count } = await prisma.voteMonthlyWinners.updateMany({ where: { month, announcedAt: null }, data: { announcedAt: new Date() } });
  return count > 0;
}

/** Posting failed, so let a later run try again. */
export const releaseWinnerAnnouncement = (month) =>
  prisma.voteMonthlyWinners.updateMany({ where: { month }, data: { announcedAt: null } });

// ── Reading ─────────────────────────────────────────────────────────────────

/** This month's most active voters, as { username, total }. */
export async function getTopVoters(limit = 10) {
  const rows = await prisma.serverListVotes.groupBy({
    by: ["username"],
    where: { counted: true, votedAt: { gte: startOfMonth() } },
    _count: { voteId: true },
    orderBy: [{ _count: { voteId: "desc" } }, { username: "asc" }],
    take: limit,
  });
  const users = await prisma.users.findMany({
    where: { username: { in: rows.map((row) => row.username) }, is_placeholder: false },
    select: { username: true },
  });
  const registered = new Map(users.map((user) => [user.username.toLowerCase(), user.username]));
  return rows.map((row) => {
    const username = registered.get(row.username.toLowerCase());
    return { username: username ?? row.username, hasProfile: Boolean(username), total: row._count.voteId };
  });
}

/** A player's votes: how many this month, and the last one on each site. */
export async function getPlayerVotes(username) {
  const [total, latest] = await Promise.all([
    prisma.serverListVotes.count({ where: { username, counted: true, votedAt: { gte: startOfMonth() } } }),
    prisma.serverListVotes.groupBy({ by: ["serviceName"], where: { username, counted: true }, _max: { votedAt: true } }),
  ]);
  return { total, lastVoted: new Map(latest.map((row) => [row.serviceName.toLowerCase(), row._max.votedAt])) };
}

export const listRecentVotes = (limit = 25) => prisma.serverListVotes.findMany({ orderBy: { voteId: "desc" }, take: limit });

/** Service names sent in the last 30 days that match no site, for the setup hint. */
export async function listUnknownServices() {
  const [seen, sites] = await Promise.all([
    prisma.serverListVotes.groupBy({
      by: ["serviceName"],
      where: { counted: false, votedAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
    }),
    listVoteSites(),
  ]);
  const known = new Set(sites.map((site) => site.serviceName.toLowerCase()));
  return seen.map((row) => row.serviceName).filter((name) => !known.has(name.toLowerCase()));
}
