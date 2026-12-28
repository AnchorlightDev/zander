import { describe, it, expect, vi } from "vitest";

const c = vi.hoisted(() => ({ events: [] }));

vi.mock("../../api/common.js", () => ({
  getGlobalImage: vi.fn(), isFeatureWebRouteEnabled: vi.fn(), setBannerCookie: vi.fn(),
}));
vi.mock("../../lib/userRateLimit.mjs", () => ({ allowUserAction: () => true }));
vi.mock("../../controllers/eventAttendeeController.js", () => ({
  addAttendee: vi.fn(), getAttendance: vi.fn(), getAttendeeList: vi.fn(), removeAttendee: vi.fn(),
}));
vi.mock("../../controllers/discordPunishmentController.js", () => ({ hasActiveWebBan: async () => false }));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: vi.fn() }));
vi.mock("../../services/eventService.js", () => ({
  getUpcomingPublishedEvents: async () => c.events,
  getAllPublishedEvents: async () => c.events,
  getPublishedEventBySlug: async (slug) => c.events.find((e) => e.slug === slug) || null,
}));
vi.mock("../../lib/avatarHelpers.js", () => ({ enrichHostsWithAvatars: async (h) => h }));
vi.mock("../../services/rankMetaService.js", () => ({ getRankMetaMap: async () => new Map(), getDonatorRankSlugs: async () => [] }));

const { default: eventsRoutes } = await import("../../routes/eventsRoutes.js");

const routes = {};
eventsRoutes(
  { get: (p, h) => { routes[`GET ${p}`] = h; }, post: () => {} },
  { siteConfiguration: { siteUrl: "https://example.test", siteName: "Site" } },
  { events: true }
);

function reply() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    header() { return this; },
    send(body) { this.body = body; return this; },
  };
}

const base = { eventId: 1, startAt: new Date("2027-01-01T10:00:00Z"), endAt: new Date("2027-01-01T11:00:00Z"), status: "published" };
const locked = {
  ...base, slug: "gold-night", title: "Gold Night", visibility: "rank", rankAccess: [{ rankSlug: "gold" }],
  description: "<p>SECRET-PLAN</p>", locationLabel: "SECRET-PLACE", serverName: "SECRET-SERVER", serverIp: "secret.example.test",
};

describe("calendar files", () => {
  it("leave the details of a rank-locked event out of the single event file", async () => {
    c.events = [locked];
    const res = reply();
    await routes["GET /events/:slug.ics"]({ params: { slug: "gold-night" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("SUMMARY:Gold Night");
    expect(res.body).not.toMatch(/SECRET|secret\.example/);
  });

  it("leave them out of the feed too, and keep public events whole", async () => {
    c.events = [locked, { ...base, eventId: 2, slug: "open", title: "Open Day", visibility: "public", description: "Everyone welcome", serverIp: "play.example.test" }];
    const res = reply();
    await routes["GET /events/feed.ics"]({ params: {} }, res);
    expect(res.body).not.toMatch(/SECRET|secret\.example/);
    expect(res.body).toContain("Everyone welcome");
    expect(res.body).toContain("play.example.test");
  });

  it("do not list a rank-locked event whose teaser is switched off, or a private one", async () => {
    c.events = [{ ...locked, teaserPublic: false }, { ...base, eventId: 3, slug: "staff", title: "Staff Only", visibility: "private" }];
    const feed = reply();
    await routes["GET /events/feed.ics"]({ params: {} }, feed);
    expect(feed.body).not.toMatch(/Gold Night|Staff Only/);
    const single = reply();
    await routes["GET /events/:slug.ics"]({ params: { slug: "gold-night" } }, single);
    expect(single.statusCode).toBe(404);
  });
});
