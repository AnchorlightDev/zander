import { describe, it, expect, vi, beforeEach } from "vitest";

const c = vi.hoisted(() => ({ event: null, update: vi.fn(), cancel: vi.fn() }));

vi.mock("../../services/eventPublishService.js", () => ({ runPublishSideEffects: vi.fn() }));
vi.mock("../../services/eventService.js", () => {
  const names = [
    "getEvents", "getEventsInRange", "getUpcomingPublishedEvents", "getAllPublishedEvents", "createEvent", "submitForReview",
    "approveEvent", "rejectEvent", "revertToDraft", "publishEvent", "updatePublishedEvent", "deleteEvent", "archiveEvent",
    "upsertEventActions", "upsertEventAnnouncements", "getPendingReviewEvents", "duplicateEvent", "applyDefaultAnnouncementsToEvents",
  ];
  return {
    ...Object.fromEntries(names.map((n) => [n, vi.fn(async () => ({}))])),
    getEventById: async () => c.event,
    updateEvent: (...a) => c.update(...a),
    cancelEvent: (...a) => c.cancel(...a),
  };
});
vi.mock("../../services/eventTemplateService.js", () => {
  const names = [
    "getTemplates", "getTemplateById", "createTemplate", "updateTemplate", "deleteTemplate", "upsertTemplateAnnouncements",
    "getDefaultAnnouncements", "upsertDefaultAnnouncements", "applyDefaultAnnouncementsToTemplates",
  ];
  return Object.fromEntries(names.map((n) => [n, vi.fn(async () => ({}))]));
});
vi.mock("../../services/eventDiscordService.js", () => {
  const names = [
    "runDiscordActionsForEvent", "editEventDiscordMessage", "editGuildScheduledEvent", "postCancellationDiscordMessage",
    "cancelGuildScheduledEvent", "postEventDiscordMessage", "createGuildScheduledEvent", "postReviewRequestDiscordMessage",
  ];
  return Object.fromEntries(names.map((n) => [n, vi.fn(async () => null)]));
});
vi.mock("../../controllers/discordController.js", () => ({ client: {} }));
vi.mock("../../api/common.js", () => ({ required: vi.fn(), optional: vi.fn() }));
vi.mock("../../controllers/supportTicketController.js", () => ({ searchLinkedUsers: vi.fn() }));

const { default: eventsApiRoute } = await import("../../api/routes/events.js");

const routes = {};
const register = (method) => (path, ...rest) => { routes[`${method} ${path}`] = rest.at(-1); };
eventsApiRoute(
  { get: register("GET"), post: register("POST"), put: register("PUT"), patch: register("PATCH"), delete: register("DELETE") },
  {}, {}, { events: true }, {}
);

async function call(path, body, permissions) {
  const res = {
    statusCode: 200, payload: null,
    status(code) { this.statusCode = code; return this; },
    send(payload) { this.payload = payload; return this; },
  };
  await routes[`POST ${path}`]({ body, session: { user: { userId: 1, username: "Editor", permissions } } }, res);
  return res;
}

const EDITOR = ["zander.web.events.edit"];
const REVIEWER = ["zander.web.events.review"];
const body = { eventId: 4, title: "T", startAt: "2027-01-01T10:00:00Z", endAt: "2027-01-01T11:00:00Z" };

beforeEach(() => {
  c.update.mockReset().mockResolvedValue({ eventId: 4 });
  c.cancel.mockReset().mockResolvedValue({ eventId: 4 });
});

describe("events API", () => {
  it("does not let an editor change an event that is waiting for review", async () => {
    c.event = { eventId: 4, status: "pending_review", creatorId: 1 };
    const res = await call("/api/events/update", body, EDITOR);
    expect(res.statusCode).toBe(403);
    expect(c.update).not.toHaveBeenCalled();
  });

  it("does not let an editor cancel someone else's draft, or an event waiting for review", async () => {
    c.event = { eventId: 4, status: "draft", creatorId: 2 };
    expect((await call("/api/events/cancel", { eventId: 4 }, EDITOR)).statusCode).toBe(403);
    c.event = { eventId: 4, status: "pending_review", creatorId: 1 };
    expect((await call("/api/events/cancel", { eventId: 4 }, EDITOR)).statusCode).toBe(403);
    expect(c.cancel).not.toHaveBeenCalled();
  });

  it("still lets an editor cancel their own draft, and a reviewer cancel any", async () => {
    c.event = { eventId: 4, status: "draft", creatorId: 1 };
    await call("/api/events/cancel", { eventId: 4 }, EDITOR);
    c.event = { eventId: 4, status: "pending_review", creatorId: 2 };
    await call("/api/events/cancel", { eventId: 4 }, REVIEWER);
    expect(c.cancel).toHaveBeenCalledTimes(2);
  });
});
