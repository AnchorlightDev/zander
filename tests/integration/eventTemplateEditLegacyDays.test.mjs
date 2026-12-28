import { describe, it, expect, vi } from "vitest";

const c = vi.hoisted(() => ({ tmpl: null }));

vi.mock("../../api/common.js", () => ({
  getGlobalImage: async () => null,
  hasPermission: async () => true,
  isFeatureWebRouteEnabled: async () => true,
  setBannerCookie: vi.fn(),
  internalApiHeaders: () => ({}),
}));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: async () => null }));
vi.mock("../../controllers/databaseController.js", () => ({ prisma: {}, default: {} }));
vi.mock("../../services/eventService.js", () => ({ getEventById: vi.fn() }));
vi.mock("../../controllers/eventAttendeeController.js", () => ({ getAttendeeList: vi.fn() }));
vi.mock("../../services/rankMetaService.js", () => ({ getSelectableRanks: async () => [] }));
vi.mock("../../lib/avatarHelpers.js", () => ({ enrichHostsWithAvatars: async (h) => h }));

const { default: dashboardEventsSiteRoute } = await import("../../routes/dashboard/events.js");

const routes = {};
let viewData = null;
const app = {
  get: (p, h) => { routes[`GET ${p}`] = h; },
  post: () => {},
  view: async (name, data) => { viewData = { name, data }; return "html"; },
};
const fakeFetch = async () => ({ json: async () => ({ success: true, data: c.tmpl }) });
dashboardEventsSiteRoute(app, fakeFetch, {}, null, { events: true }, {});

function reply() {
  return {
    statusCode: 200, body: null, redirected: null,
    status(code) { this.statusCode = code; return this; },
    header() { return this; },
    send(body) { this.body = body; return this; },
    redirect(to) { this.redirected = to; return this; },
  };
}

describe("template edit page", () => {
  it("opens a template whose weekdays are stored as a JSON string", async () => {
    c.tmpl = { templateId: 4, title: "Weekly", recurrenceType: "weekly", recurrenceDays: "[1,3]" };
    const res = reply();
    await routes["GET /dashboard/events/templates/edit"]({ query: { templateId: "4" }, session: { user: { permissions: [] } } }, res);
    expect(res.body).toBe("html");
    expect(viewData.data.recDays).toEqual([1, 3]);
  });

  it("still reads weekdays stored as an array, or none at all", async () => {
    c.tmpl = { templateId: 4, title: "Weekly", recurrenceType: "weekly", recurrenceDays: ["5", 1] };
    await routes["GET /dashboard/events/templates/edit"]({ query: { templateId: "4" }, session: { user: { permissions: [] } } }, reply());
    expect(viewData.data.recDays).toEqual([1, 5]);
    c.tmpl = { templateId: 4, title: "Once", recurrenceType: "once", recurrenceDays: null };
    await routes["GET /dashboard/events/templates/edit"]({ query: { templateId: "4" }, session: { user: { permissions: [] } } }, reply());
    expect(viewData.data.recDays).toEqual([]);
  });
});
