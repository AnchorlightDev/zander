import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ lpQueries: [], syncUserRanks: null, syncAllRanks: null }));

vi.mock("../../api/common.js", () => ({
  isFeatureEnabled: () => true,
  optional: (body, key) => body?.[key] ?? null,
}));
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class {},
  getUserPermissions: async () => [],
}));
vi.mock("../../controllers/databaseController.js", () => ({
  luckpermsDb: {
    query(sql, params, cb) {
      state.lpQueries.push({ sql, params });
      if (/FROM luckperms_players/.test(sql)) return cb(null, [{ username: "Steve", uuid: "uuid-1" }]);
      if (/FROM luckperms_groups lpGroups/.test(sql)) return cb(null, [{ rankSlug: "mod", displayName: "Mod" }]);
      return cb(null, []);
    },
  },
}));
vi.mock("../../lib/discord/rankRoleSync.mjs", () => ({
  describeRankRoleSync: () => ({ ok: true, message: "" }),
  syncMemberRankRoles: async () => ({ ok: true }),
}));
vi.mock("../../controllers/rankSyncController.js", () => ({
  syncAllRanks: (...a) => state.syncAllRanks(...a),
  syncUserRanks: (...a) => state.syncUserRanks(...a),
}));

const { default: rankApiRoute } = await import("../../api/routes/ranks.js");

const routes = {};
const app = { get: (p, h) => { routes[`GET ${p}`] = h; }, post: (p, h) => { routes[`POST ${p}`] = h; } };
const db = { query: (sql, params, cb) => cb(null, [{ userId: 7, username: "Steve", uuid: "uuid-1" }]) };
rankApiRoute(app, {}, db, { ranks: true }, { api: {} });

function makeRes() {
  return {
    sent: false,
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    send(payload) { this.payload = payload; this.sent = true; return this; },
  };
}

const writes = () => state.lpQueries.filter((q) => /^\s*(INSERT|DELETE)/.test(q.sql));
const insertedNodes = () =>
  state.lpQueries.filter((q) => /^\s*INSERT/.test(q.sql)).map((q) => q.params[1]);

beforeEach(() => {
  state.lpQueries.length = 0;
  state.syncUserRanks = vi.fn(async () => {});
  state.syncAllRanks = vi.fn(async () => {});
});

describe("POST /api/rank/user/assign with a title", () => {
  const assign = async (body) => {
    const res = makeRes();
    await routes["POST /api/rank/user/assign"]({ body }, res);
    return res;
  };

  it("does not half-apply the rank when the title is not text", async () => {
    const res = await assign({ username: "Steve", rankSlug: "mod", title: 123 });
    expect(res.statusCode).toBe(200);
    expect(res.payload.success).toBe(true);
    expect(insertedNodes()).toEqual(["group.mod"]);
    // The website's copy of the player's ranks is refreshed, not skipped.
    expect(state.syncUserRanks).toHaveBeenCalledWith("uuid-1");
  });

  it("still stores a text title, trimmed and cut to 64 characters", async () => {
    const res = await assign({ username: "Steve", rankSlug: "mod", title: `  ${"T".repeat(80)}  ` });
    expect(res.payload.success).toBe(true);
    expect(insertedNodes()).toEqual(["group.mod", `meta.group.mod.title.${"T".repeat(64)}`]);
  });
});

describe("POST /api/rank/config/:rankSlug", () => {
  const save = async (body) => {
    const res = makeRes();
    await routes["POST /api/rank/config/:rankSlug"]({ params: { rankSlug: "mod" }, body }, res);
    return res;
  };

  it("only touches the settings the request carried", async () => {
    const res = await save({ displayName: "Moderator" });
    expect(res.payload.success).toBe(true);
    // The weight, Discord role, staff and donator flags and colours stay as they were.
    expect(writes().map((q) => q.params[1])).toEqual(["displayname.%", "displayname.Moderator"]);
  });

  it("still clears a setting that was sent blank", async () => {
    await save({ discordRoleId: "", priority: "" });
    expect(writes().map((q) => q.params[1])).toEqual(["weight.%", "meta.discordid.%"]);
  });

  it("saves every setting when the whole form is sent", async () => {
    await save({
      displayName: "Mod",
      priority: "50",
      discordRoleId: "123",
      isStaff: true,
      isDonator: false,
      rankBadgeColour: "#ff0000",
      rankTextColour: "#ffffff",
    });
    expect(insertedNodes()).toEqual([
      "displayname.Mod",
      "weight.50",
      "meta.discordid.123",
      "meta.staff.1",
      "meta.donator.0",
      "meta.rankbadgecolour.#ff0000",
      "meta.ranktextcolour.#ffffff",
    ]);
  });
});
