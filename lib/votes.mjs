/**
 * lib/votes.mjs
 *
 * Rules for server list votes: reading a vote sent by a game server, and
 * checking what staff enter on the votes dashboard. No database access, so it
 * is unit-testable.
 */
import crypto from "crypto";

export const VOTE_PERMISSION = "zander.web.votes";
export const VOTE_LIMITS = { name: 100, url: 500, serviceName: 100, command: 500 };
export const ANY_SERVER = "any";

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// A leading dot marks a Bedrock player.
const USERNAME = /^\.?\w{1,16}$/;

const RANK_GROUP = /^[\w.-]{1,36}$/;

const text = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * Read a vote reported by a game server. Several servers may report the same
 * vote, so `dedupeKey` depends only on what the voting site sent and the day.
 * The day is included because some sites send the same timestamp every time.
 *
 * @returns {{ username, serviceName, votedAt: Date, dedupeKey } | null} null when unusable
 */
export function parseVote(body, now = Date.now()) {
  const username = text(body?.username);
  const serviceName = text(body?.serviceName);
  if (!USERNAME.test(username) || !serviceName || serviceName.length > VOTE_LIMITS.serviceName) return null;

  const received = Number(body.receivedAt);
  const votedAt = new Date(received > now - MAX_AGE_MS && received <= now ? received : now);
  const parts = [serviceName.toLowerCase(), username.toLowerCase(), text(String(body.timestamp ?? "")), votedAt.toISOString().slice(0, 10)];
  return { username, serviceName, votedAt, dedupeKey: crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex") };
}

/** Midnight UTC on the first of the month. */
export function startOfMonth(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * The month before `now`, as { key: "2026-02", name: "February 2026", start, end, prizeEnd },
 * in UTC. `prizeEnd` is when the next month ends, and the winner's rank with it.
 */
export function previousMonth(now = new Date()) {
  const end = startOfMonth(now);
  const start = startOfMonth(new Date(end.getTime() - 1));
  return {
    key: start.toISOString().slice(0, 7),
    name: start.toLocaleString("en", { month: "long", year: "numeric", timeZone: "UTC" }),
    start,
    end,
    prizeEnd: new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 1)),
  };
}

/** Check a top voter rank from the dashboard form. */
export function parseVoteRank(body, serverSlugs, groups) {
  const serverSlug = text(body?.serverSlug);
  const rankGroup = text(body?.rankGroup);
  if (serverSlug !== ANY_SERVER && !serverSlugs.includes(serverSlug)) return { error: "Choose a server." };
  if (!RANK_GROUP.test(rankGroup) || !groups.includes(rankGroup)) return { error: "Choose a rank." };
  return { value: { serverSlug, rankGroup, command: "", monthly: true } };
}

/**
 * Console command that gives a rank until `until`. LuckPerms removes it by
 * itself. "replace" keeps one membership if the command ever runs twice.
 * @param {string} player UUID or username
 */
export function temporaryRankCommand(player, rankGroup, until, now = new Date()) {
  if (!/^[\w.-]+$/.test(player) || !RANK_GROUP.test(rankGroup)) throw new Error(`Cannot give rank "${rankGroup}" to "${player}"`);
  const seconds = Math.floor((until.getTime() - now.getTime()) / 1000);
  return `lp user ${player} parent addtemp ${rankGroup} ${seconds}s replace`;
}

/** Check a voting site from the dashboard form. */
export function parseVoteSite(body) {
  const value = {
    name: text(body?.name),
    url: text(body?.url),
    serviceName: text(body?.serviceName),
    position: Math.trunc(Number(body?.position)) || 0,
  };
  for (const [field, label] of [["name", "Name"], ["url", "Link"], ["serviceName", "Service name"]]) {
    if (!value[field]) return { error: `${label} is required.` };
    if (value[field].length > VOTE_LIMITS[field]) return { error: `${label} is too long.` };
  }
  if (!/^https?:\/\//i.test(value.url) || !URL.canParse(value.url)) return { error: "Link must start with http:// or https://." };
  return { value };
}

/** Check a reward command from the dashboard form. */
export function parseVoteReward(body, serverSlugs) {
  const serverSlug = text(body?.serverSlug);
  const command = text(body?.command).replace(/^\/+/, "");
  if (serverSlug !== ANY_SERVER && !serverSlugs.includes(serverSlug)) return { error: "Choose a server." };
  if (!command) return { error: "Command is required." };
  if (command.length > VOTE_LIMITS.command || /[\r\n]/.test(command)) return { error: "Command must be one line of up to 500 characters." };
  return { value: { serverSlug, command, monthly: body?.monthly === "1" } };
}
