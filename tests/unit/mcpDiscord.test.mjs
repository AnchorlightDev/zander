import { createRequire } from "module";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

const config = createRequire(import.meta.url)("../../lib/config/config.cjs");
const discordState = vi.hoisted(() => ({ ready: true }));

const mockChannels = new Map([
  ["111", { id: "111", name: "general", type: 0, parentId: "999", position: 1, isTextBased: () => true }],
  ["222", { id: "222", name: "voice-chat", type: 2, parentId: "999", position: 2, isTextBased: () => false }],
  ["333", { id: "333", name: "announcements", type: 5, parentId: null, position: 0, isTextBased: () => true }],
  ["999", { id: "999", name: "Text Channels", type: 4, parentId: null, position: 0, isTextBased: () => false }],
]);

const mockGuild = {
  channels: { fetch: vi.fn(async () => mockChannels) },
};

const mockSend = vi.fn(async () => ({ id: "msg-1" }));
const mockFetchChannel = vi.fn(async (id) => {
  const ch = mockChannels.get(id);
  if (!ch) throw new Error("Unknown channel");
  return { ...ch, send: mockSend, isTextBased: ch.isTextBased };
});

vi.mock("../../controllers/discordController.js", () => ({
  client: {
    isReady: () => discordState.ready,
    guilds: { cache: { get: (id) => (id === "guild-1" ? mockGuild : undefined) } },
    channels: { fetch: (...a) => mockFetchChannel(...a) },
  },
}));

vi.mock("../../lib/discord/scheduledEmbed.mjs", () => ({
  buildScheduledEmbed: (opts) => ({ title: opts.title, description: opts.descriptionHtml }),
}));

vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));

const { discordTools } = await import("../../lib/mcp/tools/discord.mjs");

const listChannels = discordTools.find((t) => t.name === "discord_list_channels");
const postMessage = discordTools.find((t) => t.name === "discord_post_message");

const ctx = {
  user: { userId: 1, username: "tester", permissions: ["zander.web.announcements"] },
};

describe("discord_list_channels", () => {
  const savedGuildId = config.discord.guildId;
  beforeEach(() => {
    config.discord.guildId = "guild-1";
    discordState.ready = true;
  });
  afterEach(() => {
    config.discord.guildId = savedGuildId;
    discordState.ready = true;
  });

  it("says the bot is not connected only when it is not", async () => {
    discordState.ready = false;
    await expect(listChannels.handler({})).rejects.toThrow("not connected");
  });

  it("reports a missing server setting separately from an outage", async () => {
    config.discord.guildId = "";
    await expect(listChannels.handler({})).rejects.toThrow("No Discord server is set");
  });

  it("reports when the bot is not in the configured server", async () => {
    config.discord.guildId = "guild-2";
    await expect(listChannels.handler({})).rejects.toThrow("not in the configured Discord server");
  });

  it("returns all channels sorted by position", async () => {
    const result = await listChannels.handler({});
    expect(result.length).toBe(4);
    expect(result[0].position).toBeLessThanOrEqual(result[1].position);
  });

  it("filters to text channels (includes announcement type)", async () => {
    const result = await listChannels.handler({ type: "text" });
    const types = result.map((c) => c.type);
    expect(types.every((t) => t === "text" || t === "announcement")).toBe(true);
    expect(result.length).toBe(2);
  });

  it("filters to voice channels", async () => {
    const result = await listChannels.handler({ type: "voice" });
    expect(result.every((c) => c.type === "voice" || c.type === "stage")).toBe(true);
  });

  it("filters to categories", async () => {
    const result = await listChannels.handler({ type: "category" });
    expect(result.every((c) => c.type === "category")).toBe(true);
    expect(result.length).toBe(1);
  });
});

describe("discord_post_message", () => {
  it("posts a plain text message", async () => {
    const result = await postMessage.handler({ channelId: "111", content: "Hello!" }, ctx);
    expect(result.message).toBe("Message posted.");
    expect(result.messageId).toBe("msg-1");
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ content: "Hello!" }));
  });

  it("posts an embed", async () => {
    const result = await postMessage.handler(
      { channelId: "111", embedTitle: "Title", embedDescription: "Body" },
      ctx
    );
    expect(result.messageId).toBe("msg-1");
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ embeds: expect.any(Array) }));
  });

  it("replaces timestamp placeholders", async () => {
    await postMessage.handler(
      {
        channelId: "111",
        content: "Event starts {start}",
        timestamps: [{ placeholder: "{start}", dateTime: "2026-12-20T10:00:00Z", style: "F" }],
      },
      ctx
    );
    const call = mockSend.mock.calls[mockSend.mock.calls.length - 1][0];
    expect(call.content).toMatch(/<t:\d+:F>/);
    expect(call.content).not.toContain("{start}");
  });

  it("rejects when no content or embed is given", async () => {
    await expect(postMessage.handler({ channelId: "111" }, ctx)).rejects.toThrow("content");
  });

  it("rejects when the channel is not text-based", async () => {
    await expect(postMessage.handler({ channelId: "222", content: "hi" }, ctx)).rejects.toThrow(
      "not a text channel"
    );
  });

  it("rejects without permission", async () => {
    const noPerms = { ...ctx, user: { ...ctx.user, permissions: [] } };
    await expect(postMessage.handler({ channelId: "111", content: "hi" }, noPerms)).rejects.toThrow(
      "permission"
    );
  });
});

describe("toDiscordTimestamp (via placeholder replacement)", () => {
  it("converts a valid ISO date to a Discord timestamp token", async () => {
    await postMessage.handler(
      {
        channelId: "111",
        content: "{t}",
        timestamps: [{ placeholder: "{t}", dateTime: "2026-01-01T00:00:00Z", style: "R" }],
      },
      ctx
    );
    const call = mockSend.mock.calls[mockSend.mock.calls.length - 1][0];
    expect(call.content).toBe(`<t:${Math.floor(new Date("2026-01-01T00:00:00Z").getTime() / 1000)}:R>`);
  });

  it("falls back to the original string for an invalid date", async () => {
    await postMessage.handler(
      {
        channelId: "111",
        content: "{t}",
        timestamps: [{ placeholder: "{t}", dateTime: "not-a-date" }],
      },
      ctx
    );
    const call = mockSend.mock.calls[mockSend.mock.calls.length - 1][0];
    expect(call.content).toBe("not-a-date");
  });
});
