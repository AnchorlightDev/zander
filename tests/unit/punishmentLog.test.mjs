import { fileURLToPath } from "node:url";
import ejs from "ejs";
import moment from "moment";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Each database answers a COUNT with how many rows it has, then the rows.
const game = { rows: [], error: null, calls: [] };
const discord = { rows: [], error: null, calls: [] };
const users = [
  { userId: 7, uuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", username: "Alex", discordId: "555" },
  { userId: 8, uuid: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", username: "Mod", discordId: null },
];
const answer = (source) => (sql, params, done) => {
  source.calls.push({ sql, params });
  if (source.error) return done(source.error);
  return done(null, sql.includes("COUNT(*)") ? [{ total: source.rows.length }] : source.rows.slice(0, sql.includes("LIMIT ?") ? params.at(-1) : 50));
};
vi.mock("../../controllers/databaseController.js", () => ({
  default: {
    query: (sql, params, done) =>
      sql.includes("FROM users") ? done(null, sql.includes("LIKE") ? users.slice(0, 1) : users) : answer(discord)(sql, params, done),
  },
  punishmentsDb: { query: (...args) => answer(game)(...args) },
  luckpermsDb: {},
}));
vi.mock("../../controllers/userController.js", () => ({ UserGetter: class { byUsername = async () => users[0]; } }));

const { getPunishmentLog, parsePunishmentFilters } = await import("../../services/punishmentLogService.js");
const NONE = parsePunishmentFilters({});
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 25);

const gameRow = (change) => ({
  id: 1, uuid: users[0].uuid, reason: "Griefing", banned_by_uuid: users[1].uuid, time: NOW - DAY, until: 0,
  removed_by_uuid: null, removed_by_reason: null, type: "ban", status: "active", ...change,
});
const discordRow = (change) => ({
  id: 1, type: "WARN", platform: "DISCORD", reason: "Spam", created_at: new Date(NOW - 2 * DAY), expires_at: null,
  rawStatus: "ACTIVE", status: "active", target_discord_tag: "sam#1", actor_name_snapshot: "Mod", username: null, uuid: null, ...change,
});

beforeEach(() => {
  for (const source of [game, discord]) Object.assign(source, { rows: [], error: null, calls: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the punishment log", () => {
  it("puts all three sources in one list, newest first", async () => {
    game.rows = [gameRow({ id: 2 }), gameRow({ id: 1, time: NOW - 5 * DAY, banned_by_uuid: "CONSOLE" })];
    discord.rows = [discordRow(), discordRow({ id: 9, type: "PERM_BAN", platform: "WEB", created_at: new Date(NOW - 9 * DAY) })];
    const { punishments, pagination } = await getPunishmentLog(NONE, { now: NOW });
    expect(punishments.map((p) => `${p.source} ${p.type}`)).toEqual(["game ban", "discord warning", "game ban", "web ban"]);
    expect(punishments.map((p) => p.staffName)).toEqual(["Mod", "Mod", "Console", "Mod"]);
    expect(punishments.map((p) => p.playerName)).toEqual(["Alex", "sam#1", "Alex", "sam#1"]);
    expect(pagination.total).toBe(4);
  });

  it("pages across both sources without repeats or gaps", async () => {
    game.rows = [1, 3, 5].map((age) => gameRow({ id: age, time: NOW - age * DAY }));
    discord.rows = [2, 4].map((age) => discordRow({ id: age, created_at: new Date(NOW - age * DAY) }));
    const pages = [];
    for (const page of [1, 2, 3]) pages.push((await getPunishmentLog(NONE, { page, limit: 2 })).punishments.map((p) => p.id));
    expect(pages).toEqual([[1, 2], [3, 4], [5]]);
    expect((await getPunishmentLog(NONE, { page: 99, limit: 2 })).pagination).toMatchObject({ currentPage: 3, hasNext: false });
  });

  it("still lists Discord punishments, and says so, when LiteBans is down", async () => {
    game.error = new Error("connect ETIMEDOUT");
    discord.rows = [discordRow()];
    const log = await getPunishmentLog(NONE);
    expect(log.failed).toEqual(["game"]);
    expect(log.punishments).toHaveLength(1);
  });

  it("only asks the source and tables that were picked", async () => {
    await getPunishmentLog(parsePunishmentFilters({ source: "game", type: "mute" }));
    expect(discord.calls).toHaveLength(0);
    expect(game.calls[0].sql).toContain("litebans_mutes");
    expect(game.calls[0].sql).not.toContain("litebans_bans");
  });

  it("searches a player by their game and Discord accounts", async () => {
    await getPunishmentLog(parsePunishmentFilters({ player: " ale_x " }));
    expect(game.calls[0].params).toContain("a".repeat(32));
    expect(discord.calls[0].params).toEqual(["%ale\\_x%", "ale_x", 7, "555"]);
  });

  it("ignores filters it does not know", () => {
    expect(parsePunishmentFilters({ type: "nuke", source: ["game"], player: { a: 1 } })).toEqual(NONE);
  });
});

describe("a player's own punishments", () => {
  it("come with a status and an end date for every type", async () => {
    const { getUserPunishments } = await import("../../services/profileService.js");
    game.rows = [
      { punishmentId: 4, type: "mute", status: "active", time: NOW - DAY, until: NOW + DAY, bannedByUuid: users[1].uuid },
      { punishmentId: 3, type: "ban", status: "lifted", time: NOW - 2 * DAY, until: -1, removedByUuid: users[1].uuid },
    ];
    const { data } = await getUserPunishments("Alex");
    expect(data[0]).toMatchObject({ status: "active", dateStart: new Date(NOW - DAY), dateEnd: new Date(NOW + DAY), bannedByUsername: "Mod" });
    expect(data[1]).toMatchObject({ status: "lifted", dateEnd: null, removedByUsername: "Mod" });
  });

  it("report a failure rather than an empty list", async () => {
    const { getUserPunishments } = await import("../../services/profileService.js");
    game.error = new Error("connect ETIMEDOUT");
    expect((await getUserPunishments("Alex")).success).toBe(false);
  });
});

describe("the page", () => {
  const view = fileURLToPath(new URL("../../views/modules/punishments/punishments.ejs", import.meta.url));
  const pagination = { total: 1, totalPages: 1, currentPage: 1 };
  const chrome = /(header|navigationBar|footer)\.ejs$/;
  const render = async (locals) =>
    (await ejs.renderFile(
      view,
      { pageTitle: "Punishments", filters: NONE, punishments: [], failed: [], pagination, moment, ...locals },
      { includer: (path, file) => (chrome.test(path) ? { template: " " } : { filename: file }) }
    )).replace(/\s+/g, " ");
  const row = (change) => ({
    id: 1, source: "game", type: "ban", status: "active", reason: "x", date: new Date(NOW), expires: null,
    username: null, playerName: "Alex", staffName: "Mod", ...change,
  });

  it("shows a lifted ban as lifted and an ended mute as expired", async () => {
    const lifted = await render({ punishments: [row({ status: "lifted", lifterName: "Mod", liftedReason: "Appealed" })] });
    expect(lifted).toContain("by Mod: Appealed");
    expect(lifted).not.toContain("Never ends");
    const mute = await render({ punishments: [row({ type: "mute", status: "expired", expires: new Date(NOW) })] });
    expect(mute).toMatch(/bg-secondary">Expired<.*25 Dec 2026/);
    const active = await render({ punishments: [row({ type: "mute", expires: new Date(Date.now() + 5 * DAY) })] });
    expect(active).toContain("5 days left");
  });

  it("does not call a failure an empty list", async () => {
    const down = await render({ failed: ["game", "discord"], pagination: null });
    expect(down).toContain("could not be loaded");
    expect(down).not.toContain("no punishments");
    expect(await render({})).toContain("There are no punishments yet.");
    expect(await render({ filters: { ...NONE, type: "ban" } })).toContain("No punishments match your search.");
  });
});
