import { describe, it, expect, vi } from "vitest";
import { createRequire } from "module";

vi.mock("@sapphire/framework", () => ({ Command: class {} }));

const c = vi.hoisted(() => ({ posts: [] }));
vi.mock("node-fetch", () => ({
  default: async (url, init) => {
    c.posts.push({ url, body: JSON.parse(init.body) });
    return { json: async () => ({ success: true }) };
  },
}));
vi.mock("../../api/common.js", () => ({ internalApiHeaders: () => ({}) }));
vi.mock("../../controllers/userController.js", () => ({
  getUserPermissions: async () => ["zander.web.bridge"],
  UserGetter: class { async byDiscordId() { return { userId: 1, username: "Staff" }; } },
}));

const require = createRequire(import.meta.url);
const features = require("../../lib/config/features.cjs");
const { BridgeCommand } = await import("../../commands/bridge.mjs");

describe("/bridge report", () => {
  it("confirms the report when the result text is longer than an embed field", async () => {
    features.bridge = true;
    const longResult = "x".repeat(2000);
    const interaction = {
      deferred: false,
      replied: false,
      user: { id: "100000000000000001" },
      deferReply: vi.fn(async function () { this.deferred = true; }),
      editReply: vi.fn(),
      options: {
        getSubcommand: () => "report",
        getInteger: () => 42,
        getString: (name) => ({ status: "completed", result: longResult })[name] ?? null,
      },
    };

    await new BridgeCommand({}, {}).chatInputRun(interaction);

    expect(c.posts).toHaveLength(1);
    expect(c.posts[0].body.result).toBe(longResult);
    const embed = interaction.editReply.mock.calls.at(-1)[0].embeds[0].toJSON();
    expect(embed.title).toBe("Task Reported");
    expect(embed.fields[0].value.length).toBeLessThanOrEqual(1024);
  });
});
