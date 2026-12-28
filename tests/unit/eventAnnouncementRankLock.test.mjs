import { describe, it, expect, vi, beforeEach } from "vitest";

const c = vi.hoisted(() => ({ row: null, send: vi.fn(), update: vi.fn(), findArgs: null }));

vi.mock("../../controllers/databaseController.js", () => ({
  prisma: {
    event_announcements: {
      findUnique: async (args) => { c.findArgs = args; return c.row; },
      update: (...a) => c.update(...a),
    },
  },
  default: {},
}));
vi.mock("../../controllers/discordController.js", () => ({
  client: { isReady: () => true, channels: { fetch: async () => ({ isTextBased: () => true, send: c.send }) } },
}));
vi.mock("../../services/eventService.js", () => ({
  cancelDuplicatesOfSent: async () => false,
  logEventAudit: async () => {},
  updateSyncStatus: async () => {},
}));
vi.mock("../../services/rankMetaService.js", () => ({ getRankMetaMap: async () => new Map(), getDonatorRankSlugs: async () => [] }));

const { sendAnnouncement } = await import("../../services/eventAnnouncementService.js");

const event = {
  eventId: 1, title: "Gold Night", slug: "gold-night", visibility: "rank", rankAccess: [{ rankSlug: "gold" }],
  startAt: new Date("2027-01-01T10:00:00Z"), endAt: new Date("2027-01-01T11:00:00Z"),
  description: "SECRET-PLAN", locationLabel: "SECRET-PLACE", serverName: "SECRET-SERVER", serverIp: "secret.example.test",
};
const announcement = (ev) => ({
  id: 10, status: "pending", platform: "discord", channelId: "555", triggerType: "before_event", announcementType: "reminder",
  contentTemplate: "{title}: {description} at {location} on {server} ({serverIp})", event: ev,
});

beforeEach(() => {
  c.send.mockReset().mockResolvedValue({ id: "msg-1" });
  c.update.mockReset();
});

describe("scheduled Discord announcements", () => {
  it("load the event's rank list, without which a locked event looks public", async () => {
    c.row = announcement(event);
    await sendAnnouncement(10);
    expect(c.findArgs.include).toEqual({ event: { include: { rankAccess: true } } });
  });

  it("post a rank-locked event without its description, location or server address", async () => {
    c.row = announcement(event);
    await sendAnnouncement(10);
    const posted = JSON.stringify(c.send.mock.calls[0][0].embeds[0]);
    expect(posted).toContain("Gold Night");
    expect(posted).not.toMatch(/SECRET|secret\.example/);
  });

  it("do not post a private event, or a locked one with its teaser switched off", async () => {
    for (const ev of [{ ...event, visibility: "private" }, { ...event, teaserPublic: false }]) {
      c.send.mockClear();
      c.update.mockClear();
      c.row = announcement(ev);
      await sendAnnouncement(10);
      expect(c.send).not.toHaveBeenCalled();
      expect(c.update.mock.calls[0][0].data.status).toBe("cancelled");
    }
  });

  it("post a public event in full", async () => {
    c.row = announcement({ ...event, visibility: "public", rankAccess: [] });
    await sendAnnouncement(10);
    expect(JSON.stringify(c.send.mock.calls[0][0].embeds[0])).toContain("SECRET-PLAN");
  });
});
