import { describe, it, expect, vi, beforeEach } from "vitest";

let current = null;
const submitForReview = vi.fn(async () => { current = { ...current, status: "pending_review" }; });
const approveEvent = vi.fn(async () => { current = { ...current, status: "published" }; });
const publishEvent = vi.fn(async () => { current = { ...current, status: "published" }; });
const runDiscordActionsForEvent = vi.fn(async () => {});

vi.mock("../../services/eventService.js", () => ({
  getEventById: vi.fn(async () => current),
  submitForReview,
  approveEvent,
  publishEvent,
}));
vi.mock("../../services/eventDiscordService.js", () => ({ runDiscordActionsForEvent }));
vi.mock("module", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createRequire: () => () => ({ events: { discordChannelId: "chan" }, discord: { guildId: "guild" }, siteConfiguration: { siteUrl: "https://x" } }),
  };
});

const { publishEventNow, runPublishSideEffects } = await import("../../services/eventPublishService.js");

beforeEach(() => vi.clearAllMocks());

describe("publishEventNow", () => {
  it("takes a draft through review and approval (approval publishes)", async () => {
    current = { eventId: 218, status: "draft" };
    await publishEventNow(218, { actorName: "Scheduler" });
    expect(submitForReview).toHaveBeenCalled();
    expect(approveEvent).toHaveBeenCalled();
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it("approves a pending event, and publishes an approved one", async () => {
    current = { eventId: 218, status: "pending_review" };
    await publishEventNow(218);
    expect(approveEvent).toHaveBeenCalledTimes(1);
    current = { eventId: 218, status: "approved" };
    await publishEventNow(218);
    expect(publishEvent).toHaveBeenCalledTimes(1);
  });

  it("refuses events that are live, cancelled, archived or missing", async () => {
    for (const status of ["published", "cancelled", "archived"]) {
      current = { eventId: 218, status };
      await expect(publishEventNow(218)).rejects.toThrow(/218/);
    }
    current = null;
    await expect(publishEventNow(218)).rejects.toThrow(/not found/);
    expect(runDiscordActionsForEvent).not.toHaveBeenCalled();
  });

  it("runs the on-publish actions, skipping the Discord message when asked", async () => {
    current = { eventId: 218, status: "approved" };
    await publishEventNow(218, { suppressDiscordMessage: true });
    expect(runDiscordActionsForEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 218 }),
      "on_publish",
      { channelId: "chan", guildId: "guild", siteBaseUrl: "https://x" },
      { skipActionTypes: ["discord_message"] }
    );
    await runPublishSideEffects(218);
    expect(runDiscordActionsForEvent.mock.calls[1][3]).toEqual({ skipActionTypes: [] });
  });
});
