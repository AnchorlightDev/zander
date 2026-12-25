import { beforeEach, describe, expect, it, vi } from "vitest";

const attendees = {
  upsert: vi.fn(), deleteMany: vi.fn(), count: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(),
};
const events = { findMany: vi.fn() };
const createNotificationsForUsers = vi.fn();
const getPublishedEventBySlug = vi.fn();
const hasActiveWebBan = vi.fn();
const setBannerCookie = vi.fn();

vi.mock("../../controllers/databaseController.js", () => ({
  default: {}, prisma: { event_attendees: attendees, events, users: { findMany: vi.fn() } }, luckpermsDb: {}, punishmentsDb: {},
}));
vi.mock("../../controllers/notificationController.js", () => ({
  createNotificationsForUsers: (...args) => createNotificationsForUsers(...args),
}));
vi.mock("../../services/eventService.js", () => ({
  getPublishedEventBySlug: (...args) => getPublishedEventBySlug(...args),
  getUpcomingPublishedEvents: vi.fn(), getAllPublishedEvents: vi.fn(),
}));
vi.mock("../../controllers/discordPunishmentController.js", () => ({ hasActiveWebBan: (...args) => hasActiveWebBan(...args) }));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: vi.fn() }));
vi.mock("../../services/rankMetaService.js", () => ({ getRankMetaMap: vi.fn(), getDonatorRankSlugs: vi.fn() }));
vi.mock("../../lib/avatarHelpers.js", () => ({ enrichHostsWithAvatars: vi.fn() }));
vi.mock("../../api/common.js", () => ({
  getGlobalImage: vi.fn(), isFeatureWebRouteEnabled: async () => true, setBannerCookie: (...args) => setBannerCookie(...args),
}));

const { addAttendee, sendDueReminders } = await import("../../controllers/eventAttendeeController.js");
const { default: eventsRoutes } = await import("../../routes/eventsRoutes.js");

const routes = {};
eventsRoutes({ get: () => {}, post: (path, handler) => { routes[path] = handler; } }, {}, { events: true });

const HOUR = 3_600_000;
const event = (change = {}) => ({
  eventId: 3, slug: "build-night", title: "Build Night", visibility: "public",
  startAt: new Date(Date.now() + 5 * HOUR), endAt: new Date(Date.now() + 7 * HOUR), ...change,
});

async function rsvp(going, user = { userId: 8, ranks: [] }) {
  let location;
  await routes["/events/:slug/rsvp"](
    { params: { slug: "build-night" }, body: { going }, session: { user } },
    { redirect: (url) => { location = url; } }
  );
  return location;
}

beforeEach(() => {
  for (const mock of [...Object.values(attendees), events.findMany, createNotificationsForUsers, getPublishedEventBySlug, hasActiveWebBan, setBannerCookie]) mock.mockReset();
  attendees.updateMany.mockResolvedValue({ count: 1 });
  createNotificationsForUsers.mockResolvedValue(1);
  getPublishedEventBySlug.mockResolvedValue(event());
  hasActiveWebBan.mockResolvedValue(false);
});

describe("saying you are going", () => {
  it("adds and removes the signed-in person", async () => {
    expect(await rsvp("1")).toBe("/events/build-night");
    expect(attendees.upsert.mock.calls[0][0].create).toEqual({ eventId: 3, userId: 8, remindedAt: null });
    await rsvp("0");
    expect(attendees.deleteMany).toHaveBeenCalledWith({ where: { eventId: 3, userId: 8 } });
  });

  it("sends signed-out visitors to sign in first", async () => {
    expect(await rsvp("1", null)).toBe("/login?returnTo=%2Fevents%2Fbuild-night");
    expect(attendees.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ["an event for another rank", () => getPublishedEventBySlug.mockResolvedValue(event({ visibility: "rank", rankAccess: [{ rankSlug: "gold" }] }))],
    ["an event that has ended", () => getPublishedEventBySlug.mockResolvedValue(event({ endAt: new Date(Date.now() - 1000) }))],
    ["a missing event", () => getPublishedEventBySlug.mockResolvedValue(null)],
    ["a banned person", () => hasActiveWebBan.mockResolvedValue(true)],
  ])("refuses %s", async (_name, arrange) => {
    arrange();
    await rsvp("1");
    expect(attendees.upsert).not.toHaveBeenCalled();
  });

  it("stops someone joining and leaving over and over", async () => {
    getPublishedEventBySlug.mockResolvedValue(null);
    const user = { userId: 77, ranks: [] };
    for (let i = 0; i < 10; i++) await rsvp("1", user);
    getPublishedEventBySlug.mockClear();
    await rsvp("1", user);
    expect(getPublishedEventBySlug).not.toHaveBeenCalled();
    expect(setBannerCookie).toHaveBeenLastCalledWith("warning", expect.stringContaining("too often"), expect.anything());
  });
});

describe("event reminders", () => {
  const now = new Date("2027-01-01T10:00:00Z");
  const due = { eventId: 3, slug: "build-night", title: "Build Night", startAt: new Date("2027-01-01T11:00:00Z"), attendees: [{ id: 1, userId: 8 }, { id: 2, userId: 9 }] };

  it("reminds everyone going", async () => {
    events.findMany.mockResolvedValue([due]);
    expect(await sendDueReminders(now)).toBe(2);
    expect(createNotificationsForUsers).toHaveBeenCalledWith([8], expect.objectContaining({
      message: "Starts in 60 minutes.", url: "/events/build-night",
    }));
    expect(events.findMany.mock.calls[0][0].where).toMatchObject({ status: "published", deletedAt: null });
  });

  it("skips someone another run already claimed", async () => {
    events.findMany.mockResolvedValue([due]);
    attendees.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await sendDueReminders(now)).toBe(1);
  });

  it("tries again later when a reminder could not be saved", async () => {
    events.findMany.mockResolvedValue([{ ...due, attendees: [{ id: 1, userId: 8 }] }]);
    createNotificationsForUsers.mockRejectedValue(new Error("db down"));
    expect(await sendDueReminders(now)).toBe(0);
    expect(attendees.updateMany).toHaveBeenLastCalledWith({ where: { id: 1 }, data: { remindedAt: null } });
  });

  it("does not remind someone who joins in the last hour", async () => {
    await addAttendee({ eventId: 3, startAt: new Date("2027-01-01T10:30:00Z") }, 8, now);
    expect(attendees.upsert.mock.calls[0][0].create.remindedAt).toBe(now);
  });
});
