import { describe, it, expect, vi, beforeEach } from "vitest";

// A tiny event store. The fake Discord layer behaves like the real one: it
// posts, then records the message and scheduled event ids on the event.
let current = null;
let posted = [];
const tickOver = () => new Promise((r) => setTimeout(r, 5));

const runDiscordActionsForEvent = vi.fn(async (event, trigger, cfg, { skipActionTypes = [] } = {}) => {
  await tickOver();
  if (!skipActionTypes.includes("discord_message")) {
    posted.push("message");
    current = { ...current, discordMessageId: `m${posted.length}` };
  }
  if (!skipActionTypes.includes("discord_guild_event")) {
    posted.push("guild_event");
    current = { ...current, discordGuildEventId: `g${posted.length}` };
  }
});

vi.mock("../../services/eventService.js", () => ({
  getEventById: vi.fn(async () => current),
  submitForReview: vi.fn(),
  approveEvent: vi.fn(),
  publishEvent: vi.fn(),
}));
vi.mock("../../services/eventDiscordService.js", () => ({ runDiscordActionsForEvent }));
vi.mock("module", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createRequire: () => () => ({ events: { discordChannelId: "chan" }, discord: { guildId: "guild" } }) };
});

const { runPublishSideEffects } = await import("../../services/eventPublishService.js");

beforeEach(() => {
  vi.clearAllMocks();
  posted = [];
  current = { eventId: 5, status: "published", discordMessageId: null, discordGuildEventId: null };
});

describe("runPublishSideEffects", () => {
  it("announces once when two publish requests overlap", async () => {
    await Promise.all([runPublishSideEffects(5), runPublishSideEffects(5)]);
    expect(posted).toEqual(["message", "guild_event"]);
  });

  it("does not announce again for an event that already has its message and scheduled event", async () => {
    current = { ...current, discordMessageId: "m0", discordGuildEventId: "g0" };
    await runPublishSideEffects(5);
    expect(posted).toEqual([]);
  });

  it("keeps running for later events after one run fails", async () => {
    runDiscordActionsForEvent.mockRejectedValueOnce(new Error("discord down"));
    await expect(runPublishSideEffects(5)).rejects.toThrow("discord down");
    await runPublishSideEffects(5);
    expect(posted).toEqual(["message", "guild_event"]);
  });
});
