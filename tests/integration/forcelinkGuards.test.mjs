import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@sapphire/framework", () => ({ Command: class { constructor() { this.container = { client: {} }; } } }));

const c = vi.hoisted(() => ({ users: {}, players: {}, perms: {}, link: vi.fn(), sql: [] }));

vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class {
    async byDiscordId(id) { return c.users[id] || null; }
    async byUsername(name) { return c.players[name] || null; }
  },
  getUserPermissions: async (user) => c.perms[user.userId],
  linkDiscordAccount: (...a) => c.link(...a),
  mergePlaceholderUser: vi.fn(),
  resolveDiscordLinkConflict: () => "none",
  unlinkDiscordAccount: vi.fn(),
}));
vi.mock("../../lib/discord/rankRoleSync.mjs", () => ({
  describeRankRoleSync: () => ({ ok: true, message: "ok" }),
  syncMemberRankRoles: async () => ({}),
  stripAllTrackedRankRoles: async () => {},
}));
vi.mock("../../lib/discord/linkedRoleSync.mjs", () => ({ syncLinkedRoleForDiscordId: async () => {} }));
vi.mock("../../controllers/webstoreController.js", () => ({ retryDeferredDiscordRoles: async () => {} }));
vi.mock("../../controllers/databaseController.js", () => ({
  default: { query: (sql, _params, cb) => { c.sql.push(sql); cb(null); } },
}));

const { ForceLinkCommand } = await import("../../commands/forcelink.mjs").then((m) => ({
  ForceLinkCommand: m.ForceLinkCommand || m.default || Object.values(m).find((v) => typeof v === "function"),
}));

const STAFF = "100000000000000001";
const PLAYER = "100000000000000002";

async function run(targetDiscordId, minecraftUsername) {
  const interaction = {
    deferReply: vi.fn(),
    editReply: vi.fn(),
    user: { id: STAFF },
    guildId: "g",
    options: {
      getUser: () => ({ id: targetDiscordId, username: "someone" }),
      getString: () => minecraftUsername,
    },
  };
  await new ForceLinkCommand({}, {}).chatInputRun(interaction);
  return JSON.stringify(interaction.editReply.mock.calls.at(-1)[0]);
}

beforeEach(() => {
  c.link.mockReset();
  c.sql.length = 0;
  c.users = { [STAFF]: { userId: 1, username: "Helper", uuid: "u-1" } };
  c.players = {
    Owner: { userId: 2, username: "Owner", uuid: "u-2", account_registered: new Date() },
    Newbie: { userId: 3, username: "Newbie", uuid: "u-3", account_registered: null },
    Helper: { userId: 1, username: "Helper", uuid: "u-1", account_registered: new Date() },
  };
  c.perms = { 1: ["zander.discord.forcelink"], 2: ["*"], 3: [] };
});

describe("/forcelink", () => {
  it("refuses to link your own Discord account to another player", async () => {
    expect(await run(STAFF, "Newbie")).toContain("your own Discord account");
    expect(c.link).not.toHaveBeenCalled();
  });

  it("refuses to link anyone to an account that holds permissions you do not", async () => {
    expect(await run(PLAYER, "Owner")).toContain("holds permissions you do not");
    expect(c.link).not.toHaveBeenCalled();
  });

  it("refuses when the target's permissions could not be read", async () => {
    c.perms[3] = Object.assign([], { lookupFailed: true });
    expect(await run(PLAYER, "Newbie")).toContain("holds permissions you do not");
    expect(c.link).not.toHaveBeenCalled();
  });

  it("links an ordinary player, clearing an email and password nobody proved were theirs", async () => {
    expect(await run(PLAYER, "Newbie")).toContain("Account Force-Linked");
    expect(c.link).toHaveBeenCalledWith(3, PLAYER, "someone");
    const update = c.sql.find((sql) => sql.startsWith("UPDATE users"));
    expect(update).toContain("password_hash=NULL");
    expect(update).toContain("account_registered IS NULL");
  });
});
