import { describe, it, expect, vi, beforeEach } from "vitest";

const mockEdit = vi.fn().mockResolvedValue({});
const mockSend = vi.fn().mockResolvedValue({ id: "msg-1" });
const mockGuild = {
  scheduledEvents: { create: vi.fn(), fetch: vi.fn(async () => ({ edit: mockEdit })) },
};
const mockClient = {
  isReady: () => true,
  guilds: { fetch: vi.fn(async () => mockGuild) },
  channels: { fetch: vi.fn(async () => ({ isTextBased: () => true, send: mockSend })) },
};

vi.mock("../../controllers/discordController.js", () => ({ client: mockClient }));
vi.mock("../../services/eventService.js", () => ({
  updateSyncStatus: vi.fn().mockResolvedValue(undefined),
  logEventAudit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("discord.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, SapphireClient: class { constructor() {} } };
});
vi.mock("../../controllers/databaseController.js", () => ({
  default: {},
  prisma: { event_actions: { update: vi.fn().mockResolvedValue({}) } },
}));
vi.mock("../../services/rankMetaService.js", () => ({ getRankMetaMap: async () => new Map(), getDonatorRankSlugs: async () => [] }));

const {
  editGuildScheduledEvent,
  postCancellationDiscordMessage,
  runDiscordActionsForEvent,
} = await import("../../services/eventDiscordService.js");

const baseEvent = {
  eventId: 1,
  title: "Test Event",
  startAt: new Date(Date.now() + 7 * 86400_000),
  endAt: new Date(Date.now() + 7 * 86400_000 + 2 * 3600_000),
  description: "<p>SECRET-PLAN</p>",
  visibility: "public",
  locationType: "external",
  locationLabel: "SECRET-PLACE",
  serverIp: "secret.example.test",
  bannerUrl: null,
  slug: "test-event",
  hosts: [],
  rankAccess: [],
  status: "published",
  publishedAt: new Date(),
  discordGuildEventId: null,
  discordMessageId: null,
  discordChannelId: null,
  actions: [],
};

const cancelAction = { id: 9, enabled: true, trigger: "on_cancel", actionType: "discord_message", config: {} };

beforeEach(() => vi.clearAllMocks());

describe("cancellation notice", () => {
  it("is not posted for an event that was never published", async () => {
    const draft = { ...baseEvent, status: "cancelled", publishedAt: null, actions: [cancelAction] };
    await runDiscordActionsForEvent(draft, "on_cancel", { channelId: "public-channel" });
    await postCancellationDiscordMessage(draft, "public-channel");
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("is not posted for a published private event", async () => {
    const priv = { ...baseEvent, status: "cancelled", visibility: "private", actions: [cancelAction] };
    await runDiscordActionsForEvent(priv, "on_cancel", { channelId: "public-channel" });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("is posted for a published public event", async () => {
    const live = { ...baseEvent, status: "cancelled", actions: [cancelAction] };
    await runDiscordActionsForEvent(live, "on_cancel", { channelId: "public-channel" });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][0].embeds[0].data.title).toContain("Test Event");
  });

  it("is posted wherever the announcement went out, even if the event is private now", async () => {
    const announced = { ...baseEvent, status: "cancelled", visibility: "private", discordMessageId: "m1", discordChannelId: "c1", actions: [cancelAction] };
    await runDiscordActionsForEvent(announced, "on_cancel", { channelId: "public-channel" });
    expect(mockClient.channels.fetch).toHaveBeenCalledWith("c1");
    expect(mockSend).toHaveBeenCalledTimes(1);
  });
});

describe("editing the Discord scheduled event of an event made private", () => {
  it("clears the description and withholds the location", async () => {
    await editGuildScheduledEvent({ ...baseEvent, visibility: "private" }, "guild-1", "ge-1");
    expect(mockEdit).toHaveBeenCalledTimes(1);
    const data = mockEdit.mock.calls[0][0];
    expect(data.description).toBe("");
    expect(data.entityMetadata.location).toBe("Members only");
    expect(JSON.stringify(data)).not.toMatch(/SECRET|secret\.example/);
  });

  it("still writes the real details for a public event", async () => {
    await editGuildScheduledEvent(baseEvent, "guild-1", "ge-1");
    const data = mockEdit.mock.calls[0][0];
    expect(data.description).toContain("SECRET-PLAN");
    expect(data.entityMetadata.location).toBe("SECRET-PLACE");
  });
});
