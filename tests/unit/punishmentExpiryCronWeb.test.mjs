import { describe, it, expect, vi, beforeEach } from "vitest";

const c = vi.hoisted(() => ({ tick: null, unban: vi.fn(), expired: [], expire: vi.fn() }));

vi.mock("node-cron", () => ({
  default: { schedule: (_expr, fn) => { c.tick = fn; return { start() {} }; } },
}));
vi.mock("../../controllers/discordController.js", () => ({
  client: {
    isReady: () => true,
    guilds: { fetch: async () => ({ members: { unban: c.unban, fetch: vi.fn() } }) },
  },
}));
vi.mock("../../controllers/discordPunishmentController.js", () => ({
  getExpiredActivePunishments: async () => c.expired,
  expirePunishment: (...a) => c.expire(...a),
  getAllActivePunishments: async () => [],
  hasOtherEnforcedPunishment: async () => false,
}));

await import("../../cron/punishmentExpiryCron.js");

beforeEach(() => {
  c.unban.mockReset();
  c.expire.mockReset();
});

describe("punishment expiry job", () => {
  it("ends an expired website ban, which has nothing to lift in Discord", async () => {
    c.expired = [{ id: 5, type: "TEMP_BAN", platform: "WEB", target_discord_user_id: null, target_player_id: 9 }];
    await c.tick();
    expect(c.expire).toHaveBeenCalledWith(5);
    expect(c.unban).not.toHaveBeenCalled();
  });

  it("ends an expired website ban for a player who has linked Discord without unbanning them there", async () => {
    c.expired = [{ id: 6, type: "TEMP_BAN", platform: "WEB", target_discord_user_id: "123", target_player_id: 9 }];
    await c.tick();
    expect(c.expire).toHaveBeenCalledWith(6);
    expect(c.unban).not.toHaveBeenCalled();
  });
});
