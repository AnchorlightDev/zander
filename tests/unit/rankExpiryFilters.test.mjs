import { beforeEach, describe, expect, it, vi } from "vitest";

// A temporary rank that has run out must not show on /staff, on a profile or
// in the rank CSV export, even while LuckPerms still holds the row. The
// stand-in LuckPerms database drops expired rows only when the query asks it
// to, the way MySQL would.

const lp = vi.hoisted(() => ({ userPermissions: [], players: [], groupPermissions: [], groups: [] }));
const lpQuery = vi.hoisted(() => vi.fn());
const dbQuery = vi.hoisted(() => vi.fn());

vi.mock("../../controllers/databaseController.js", () => ({
  default: { query: dbQuery },
  luckpermsDb: { query: lpQuery },
  punishmentsDb: { query: vi.fn() },
}));
vi.mock("../../api/common.js", () => ({
  hashEmail: vi.fn(async () => "hash"),
  hasPermission: vi.fn(async () => true),
  isFeatureWebRouteEnabled: vi.fn(async () => true),
  setBannerCookie: vi.fn(),
}));
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class {},
  getProfilePicture: vi.fn(async () => null),
}));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: vi.fn(async () => null) }));
vi.mock("../../controllers/rankPermissionController.js", () => ({
  applyRankPermissions: vi.fn(),
  diffPermissions: vi.fn(),
  getRankPermissions: vi.fn(),
}));

const NOW = Math.floor(Date.now() / 1000);
const ASKS_FOR_UNEXPIRED = /expiry IS NULL OR (\w+\.)?expiry = 0 OR (\w+\.)?expiry > UNIX_TIMESTAMP\(\)/i;
const live = (row) => !row.expiry || row.expiry > NOW;

function answerLuckPerms(sql, params) {
  const text = sql.replace(/\s+/g, " ");
  if (/FROM luckperms_groups/i.test(text)) return lp.groups;
  if (/SELECT uuid, username FROM luckperms_players/i.test(text)) return lp.players;
  if (/FROM luckperms_group_permissions/i.test(text)) return lp.groupPermissions;
  if (/FROM luckperms_user_permissions/i.test(text)) {
    if (/LIKE 'meta\.group\.%\.title\.%'/i.test(text) && !/LIKE 'group\.%'/i.test(text)) return [];
    let rows = lp.userPermissions.filter((r) => r.permission.startsWith("group."));
    if (ASKS_FOR_UNEXPIRED.test(text)) rows = rows.filter(live);
    if (/WHERE uuid = \?/i.test(text)) rows = rows.filter((r) => r.uuid === params[0]);
    if (/permission IN \(/i.test(text)) rows = rows.filter((r) => params.includes(r.permission));
    return rows.map((r) => ({
      uuid: r.uuid,
      username: lp.players.find((p) => p.uuid === r.uuid)?.username || null,
      rankSlug: r.permission.slice("group.".length),
      title: null,
    }));
  }
  throw new Error(`Unexpected LuckPerms SQL in test: ${text.slice(0, 120)}`);
}

const ALEX = "aaaaaaaa-0000-0000-0000-000000000001";
const BLAKE = "bbbbbbbb-0000-0000-0000-000000000002";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  lp.groups = [{ rankSlug: "mod", displayName: "Mod", priority: "10", isStaff: "1", isDonator: "0", rankDescription: "" }];
  lp.groupPermissions = [{ name: "mod", permission: "meta.staff.1" }, { name: "mod", permission: "displayname.Mod" }];
  lp.players = [{ uuid: ALEX, username: "Alex" }, { uuid: BLAKE, username: "Blake" }];
  lp.userPermissions = [
    { uuid: ALEX, permission: "group.mod", expiry: 0 }, // permanent
    { uuid: BLAKE, permission: "group.mod", expiry: NOW - 3600 }, // ran out an hour ago
  ];
  lpQuery.mockReset();
  lpQuery.mockImplementation((sql, params, cb) => {
    const done = typeof params === "function" ? params : cb;
    const args = typeof params === "function" ? [] : params;
    try {
      done(null, answerLuckPerms(sql, args));
    } catch (error) {
      done(error);
    }
  });
  dbQuery.mockReset();
  dbQuery.mockImplementation((sql, params, cb) => {
    const done = typeof params === "function" ? params : cb;
    if (/FROM users WHERE LOWER\(username\)/i.test(sql)) {
      const name = String(params[0]).toLowerCase();
      const player = lp.players.find((p) => p.username.toLowerCase() === name);
      return done(null, player ? [{ userId: 1, username: player.username, uuid: player.uuid }] : []);
    }
    return done(null, []);
  });
});

describe("expired temporary ranks", () => {
  it("are left off the staff page", async () => {
    const { getStaffPageData } = await import("../../controllers/staffController.js");
    const data = await getStaffPageData();
    expect(data.rankUsers.map((u) => u.username)).toEqual(["Alex"]);
  });

  it("are left off a player's profile", async () => {
    const { getUserRanks } = await import("../../services/profileService.js");
    expect((await getUserRanks("Alex")).map((r) => r.rankSlug)).toEqual(["mod"]);
    expect(await getUserRanks("Blake")).toEqual([]);
  });

  it("are left out of the rank CSV export", async () => {
    const { default: dashboardRanksRoute } = await import("../../routes/dashboard/ranks.js");
    const routes = {};
    const register = (path, handler) => { routes[path] = handler; };
    dashboardRanksRoute({ get: register, post: register }, null, {}, null, { ranks: true }, {});
    let body;
    const res = { header() { return this; }, status() { return this; }, send(value) { body = value; return this; } };
    await routes["/dashboard/ranks/export-csv"]({ query: { ranks: "mod" }, session: { user: { permissions: ["zander.web.ranks"] } } }, res);
    expect(body).toContain("Alex");
    expect(body).not.toContain("Blake");
  });

  it("a rank that has not run out yet still counts", async () => {
    lp.userPermissions[1].expiry = NOW + 3600;
    const { getUserRanks } = await import("../../services/profileService.js");
    expect((await getUserRanks("Blake")).map((r) => r.rankSlug)).toEqual(["mod"]);
  });
});
