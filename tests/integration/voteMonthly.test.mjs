/** Month end for votes: once only, retried when Discord fails, nothing posted without a channel. */
import { createRequire } from "module";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { votes, discord } = vi.hoisted(() => ({
  votes: {
    claimWinnerAnnouncement: vi.fn(),
    closeVoteMonth: vi.fn(),
    deliverVoteRewards: vi.fn(),
    listMonthWinners: vi.fn(),
    releaseWinnerAnnouncement: vi.fn(),
  },
  discord: { isReady: vi.fn(), channels: { fetch: vi.fn() } },
}));
vi.mock("../../controllers/voteController.js", () => votes);
vi.mock("../../controllers/discordController.js", () => ({ client: discord }));

const config = createRequire(import.meta.url)("../../lib/config/config.cjs");
const { processVoteMonth } = await import("../../services/voteMonthlyService.js");

const now = new Date("2026-03-01T01:05:00Z");
const send = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  config.votes = { announcementChannelId: "123" };
  votes.closeVoteMonth.mockResolvedValue([{ username: "Steve_1", total: 9 }]);
  votes.listMonthWinners.mockResolvedValue([{ username: "Steve_1", total: 9 }]);
  votes.claimWinnerAnnouncement.mockResolvedValue(true);
  votes.deliverVoteRewards.mockResolvedValue(1);
  discord.isReady.mockReturnValue(true);
  discord.channels.fetch.mockResolvedValue({ isTextBased: () => true, send });
});

describe("processVoteMonth", () => {
  it("gives prizes and posts the winner without pinging anyone", async () => {
    await processVoteMonth(now);
    expect(votes.closeVoteMonth.mock.calls[0][0].key).toBe("2026-02");
    expect(votes.deliverVoteRewards).toHaveBeenCalledWith("Steve_1");
    const [message] = send.mock.calls[0];
    expect(message.allowedMentions).toEqual({ parse: [] });
    expect(message.embeds[0].data.title).toBe("Top voter of February 2026");
    expect(message.embeds[0].data.description).toContain("**Steve\\_1** with 9 votes!");
  });

  it("waits an hour for late votes", async () => {
    await processVoteMonth(new Date("2026-03-01T00:05:00Z"));
    expect(votes.closeVoteMonth).not.toHaveBeenCalled();
  });

  it("does not post twice", async () => {
    votes.closeVoteMonth.mockResolvedValue([]);
    votes.claimWinnerAnnouncement.mockResolvedValue(false);
    await processVoteMonth(now);
    expect(send).not.toHaveBeenCalled();
  });

  it("tries again later when Discord is not ready or refuses", async () => {
    discord.isReady.mockReturnValue(false);
    await processVoteMonth(now);
    expect(votes.claimWinnerAnnouncement).not.toHaveBeenCalled();

    discord.isReady.mockReturnValue(true);
    send.mockRejectedValue(new Error("Missing Access"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await processVoteMonth(now);
    expect(votes.releaseWinnerAnnouncement).toHaveBeenCalledWith("2026-02");
  });

  it("with no channel, marks the month as handled and posts nothing", async () => {
    config.votes.announcementChannelId = "";
    await processVoteMonth(now);
    expect(votes.claimWinnerAnnouncement).toHaveBeenCalled();
    expect(discord.channels.fetch).not.toHaveBeenCalled();
  });

  it("keeps a large tie within Discord's limit", async () => {
    votes.listMonthWinners.mockResolvedValue(Array.from({ length: 500 }, (_, i) => ({ username: `Player_number_${i}`, total: 1 })));
    await processVoteMonth(now);
    const { description } = send.mock.calls[0][0].embeds[0].data;
    expect(description.length).toBeLessThan(4096);
    expect(description).toContain("and 470 more with 1 vote each!");
  });
});
