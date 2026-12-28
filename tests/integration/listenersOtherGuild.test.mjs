import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";

vi.mock("@sapphire/framework", () => ({ Listener: class {} }));

const c = vi.hoisted(() => ({ create: vi.fn(), webhook: vi.fn(), booster: vi.fn() }));
vi.mock("../../controllers/discordPunishmentController.js", () => ({
  createPunishment: (...a) => c.create(...a),
  hasActivePunishment: async () => false,
}));
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class { async byDiscordId() { return null; } },
}));
vi.mock("../../commands/punish.mjs", () => ({
  sendPunishmentWebhook: (...a) => c.webhook(...a),
  getTargetTag: (user) => user.tag,
}));
vi.mock("../../controllers/boosterRewardController.js", () => ({
  syncBoosterRewardsForMember: (...a) => c.booster(...a),
}));

const require = createRequire(import.meta.url);
const config = require("../../lib/config/config.cjs");
const { GuildBanAddListener } = await import("../../listeners/guildBanAdd.js");
const { GuildMemberRemoveListener } = await import("../../listeners/guildMemberRemove.js");
const { BoosterRewardsListener } = await import("../../listeners/boosterRewards.js");

const MAIN = "200000000000000001";
const OTHER = "200000000000000002";
const USER = { id: "100000000000000002", tag: "t#0001" };
const MOD = { id: "100000000000000003", tag: "mod#0001" };

function guild(id, auditTargetId) {
  return {
    id,
    members: { me: { id: "100000000000000009", permissions: { has: () => true } } },
    fetchAuditLogs: async () => ({
      entries: [{ target: { id: auditTargetId }, executor: MOD, reason: "r", createdTimestamp: Date.now() }],
    }),
  };
}

async function runWithTimers(promise) {
  await vi.runAllTimersAsync();
  return promise;
}

let savedDiscord;
beforeEach(() => {
  vi.useFakeTimers();
  c.create.mockReset();
  c.webhook.mockReset();
  c.booster.mockReset();
  savedDiscord = config.discord;
  config.discord = { ...(config.discord || {}), guildId: MAIN };
});
afterEach(() => {
  vi.useRealTimers();
  config.discord = savedDiscord;
});

describe("native ban and kick listeners", () => {
  it("ignore a ban in a guild that is not the configured one", async () => {
    await runWithTimers(new GuildBanAddListener({}, {}).run({ guild: guild(OTHER, USER.id), user: USER }));
    expect(c.create).not.toHaveBeenCalled();
    expect(c.webhook).not.toHaveBeenCalled();
  });

  it("still record a ban in the configured guild", async () => {
    await runWithTimers(new GuildBanAddListener({}, {}).run({ guild: guild(MAIN, USER.id), user: USER }));
    expect(c.create).toHaveBeenCalledTimes(1);
    expect(c.create.mock.calls[0][0]).toMatchObject({ type: "PERM_BAN", targetDiscordUserId: USER.id });
  });

  it("ignore a kick in a guild that is not the configured one", async () => {
    await runWithTimers(new GuildMemberRemoveListener({}, {}).run({ guild: guild(OTHER, USER.id), user: USER }));
    expect(c.create).not.toHaveBeenCalled();
    expect(c.webhook).not.toHaveBeenCalled();
  });

  it("still record a kick in the configured guild", async () => {
    await runWithTimers(new GuildMemberRemoveListener({}, {}).run({ guild: guild(MAIN, USER.id), user: USER }));
    expect(c.create).toHaveBeenCalledTimes(1);
    expect(c.create.mock.calls[0][0]).toMatchObject({ type: "DISCORD_KICK", targetDiscordUserId: USER.id });
  });
});

describe("booster rewards listener", () => {
  const boost = (guildId) => [
    { premiumSince: null },
    { id: USER.id, guild: { id: guildId }, user: { bot: false }, premiumSince: new Date() },
  ];

  it("ignores a boost of a guild that is not the configured one", async () => {
    await new BoosterRewardsListener({}, {}).run(...boost(OTHER));
    expect(c.booster).not.toHaveBeenCalled();
  });

  it("still syncs a boost of the configured guild", async () => {
    await new BoosterRewardsListener({}, {}).run(...boost(MAIN));
    expect(c.booster).toHaveBeenCalledTimes(1);
  });
});
