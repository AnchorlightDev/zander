import { describe, it, expect, vi, beforeEach } from "vitest";
import { createRequire } from "module";

vi.mock("@sapphire/framework", () => ({ Command: class {} }));

const c = vi.hoisted(() => ({ lift: vi.fn(), create: vi.fn() }));
vi.mock("../../controllers/discordPunishmentController.js", () => ({
  createPunishment: (...a) => c.create(...a),
  getActivePunishments: async () => [{ id: 2, type: "PERM_MUTE" }],
  getPunishmentHistory: vi.fn(),
  liftPunishment: (...a) => c.lift(...a),
  hasActivePunishment: vi.fn(),
}));
vi.mock("../../controllers/userController.js", () => ({
  getUserPermissions: async () => ["*"],
  UserGetter: class { async byDiscordId() { return { userId: 1, username: "Mod" }; } },
}));
vi.mock("../../services/profileService.js", () => ({ getUserPunishments: vi.fn() }));
vi.mock("../../lib/discord/webhooks.mjs", () => ({ sendWebhookMessage: vi.fn() }));

const require = createRequire(import.meta.url);
const features = require("../../lib/config/features.cjs");
const { PunishCommand } = await import("../../commands/punish.mjs");

const ACTOR = "100000000000000001";
const TARGET = "100000000000000002";

function interactionFor(subcommand, fetchMember) {
  const ban = vi.fn();
  return {
    ban,
    deferReply: vi.fn(),
    editReply: vi.fn(),
    user: { id: ACTOR, tag: "mod#0001" },
    client: { channels: { fetch: async () => null } },
    options: {
      getSubcommand: () => subcommand,
      getUser: () => ({ id: TARGET, tag: "t#0001", send: vi.fn() }),
      getString: (name) => (name === "reason" ? "reason" : null),
      getBoolean: () => null,
    },
    guild: { name: "Guild", members: { ban, unban: vi.fn(), fetch: fetchMember } },
  };
}

function lastReply(interaction) {
  return JSON.stringify(interaction.editReply.mock.calls.at(-1)[0]);
}

beforeEach(() => {
  c.lift.mockReset();
  c.create.mockReset();
  features.discord = { ...(features.discord || {}), punishments: true };
});

describe("/punish when Discord cannot look up a member", () => {
  it("does not ban when the lookup fails for a reason other than the member being gone", async () => {
    const interaction = interactionFor("ban", async () => {
      throw Object.assign(new Error("Service Unavailable"), { status: 503 });
    });
    await new PunishCommand({}, {}).chatInputRun(interaction);
    expect(interaction.ban).not.toHaveBeenCalled();
    expect(c.create).not.toHaveBeenCalled();
    expect(lastReply(interaction)).toMatch(/Could not look up/);
  });

  it("does not lift mute records when the member lookup fails", async () => {
    const interaction = interactionFor("unmute", async () => {
      throw Object.assign(new Error("timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" });
    });
    await new PunishCommand({}, {}).chatInputRun(interaction);
    expect(c.lift).not.toHaveBeenCalled();
    expect(lastReply(interaction)).toMatch(/Could not look up/);
  });

  it("still treats an unknown member as not in the server", async () => {
    const command = new PunishCommand({}, {});
    const gone = { guild: { members: { fetch: async () => { throw Object.assign(new Error("Unknown Member"), { code: 10007 }); } } } };
    expect(await command.fetchGuildMember(gone, TARGET)).toBeNull();
  });
});

describe("/punish reason length", () => {
  it("caps every reason option so the Discord audit log reason fits", () => {
    let built;
    new PunishCommand({}, {}).registerApplicationCommands({ registerChatInputCommand: (b) => { built = b; } });
    const json = built.toJSON();
    const reasons = json.options.flatMap((sub) => (sub.options || []).filter((o) => o.name === "reason"));
    expect(reasons.length).toBe(8);
    for (const reason of reasons) {
      expect(reason.max_length).toBeLessThanOrEqual(500);
    }
  });
});
