import { describe, it, expect, vi } from "vitest";

vi.mock("@sapphire/framework", () => ({ Command: class {} }));

const c = vi.hoisted(() => ({ lift: vi.fn() }));
vi.mock("../../controllers/discordPunishmentController.js", () => ({
  createPunishment: vi.fn(),
  getActivePunishments: async () => [{ id: 1, type: "PERM_BAN" }, { id: 2, type: "PERM_MUTE" }],
  getPunishmentHistory: vi.fn(),
  liftPunishment: (...a) => c.lift(...a),
  hasActivePunishment: vi.fn(),
}));
vi.mock("../../controllers/userController.js", () => ({
  getUserPermissions: vi.fn(),
  UserGetter: class { async byDiscordId() { return null; } },
}));
vi.mock("../../services/profileService.js", () => ({ getUserPunishments: vi.fn() }));
vi.mock("../../lib/discord/webhooks.mjs", () => ({ sendWebhookMessage: vi.fn() }));

const { PunishCommand } = await import("../../commands/punish.mjs");

function interactionFor(targetId) {
  const removeRole = vi.fn();
  return {
    removeRole,
    unban: vi.fn(),
    editReply: vi.fn(),
    user: { id: "100000000000000001", tag: "mod#0001" },
    options: { getUser: () => ({ id: targetId, tag: "t#0001" }), getString: () => "reason" },
    get guild() {
      return {
        name: "Guild",
        members: { unban: this.unban, fetch: async () => ({ roles: { remove: removeRole, cache: new Map() } }) },
      };
    },
  };
}

describe("/punish unban and unmute", () => {
  it("do not let a moderator lift their own ban", async () => {
    const interaction = interactionFor("100000000000000001");
    await new PunishCommand({}, {}).handleUnban(interaction, { userId: 1 });
    expect(interaction.editReply.mock.calls[0][0].content).toMatch(/your own punishment/);
    expect(interaction.unban).not.toHaveBeenCalled();
    expect(c.lift).not.toHaveBeenCalled();
  });

  it("do not let a moderator lift their own mute", async () => {
    const interaction = interactionFor("100000000000000001");
    await new PunishCommand({}, {}).handleUnmute(interaction, { userId: 1 });
    expect(interaction.editReply.mock.calls[0][0].content).toMatch(/your own punishment/);
    expect(interaction.removeRole).not.toHaveBeenCalled();
    expect(c.lift).not.toHaveBeenCalled();
  });
});
