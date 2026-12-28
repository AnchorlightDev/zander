import { describe, it, expect, vi, beforeEach } from "vitest";

const c = vi.hoisted(() => ({ update: vi.fn(), banner: vi.fn() }));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: vi.fn() }));
vi.mock("../../api/common.js", () => ({
  isFeatureWebRouteEnabled: vi.fn(), getGlobalImage: vi.fn(), hasPermission: async () => true,
  setBannerCookie: (...a) => c.banner(...a),
}));
vi.mock("../../admin/adminHelpers.js", () => ({ adminViewData: vi.fn() }));
vi.mock("../../controllers/databaseController.js", () => ({ luckpermsDb: {} }));
vi.mock("../../controllers/supportTicketController.js", () => {
  const names = [
    "getSupportCategories", "getSupportCategoriesWithPermissions", "addCategoryPermission", "removeCategoryPermission",
    "createSupportCategory", "deleteSupportCategory", "getAllTickets", "getTicketsByCategory", "notifyTicketStatusChange",
    "getCategoryPermissions", "updateSupportCategory", "deleteTicketChannel", "recreateTicketChannel", "repairPendingTicketChannelNames",
  ];
  return {
    ...Object.fromEntries(names.map((n) => [n, vi.fn(async () => [])])),
    getTicketById: async () => ({ ticketId: 9, categoryId: 1, discordChannelId: "1" }),
    getCategoryById: async () => ({ categoryId: 1, name: "General" }),
    updateTicketStatus: (...a) => c.update(...a),
  };
});

const { default: supportDashboardRoutes } = await import("../../routes/dashboard/support.js");

const routes = {};
const register = (method) => (path, ...rest) => { routes[`${method} ${path}`] = rest.at(-1); };
supportDashboardRoutes({ get: register("GET"), post: register("POST") }, null, vi.fn(), {}, {}, {}, {}, {});

async function setStatus(body) {
  const res = { redirect: vi.fn(), send: vi.fn(), header() { return this; }, status() { return this; } };
  await routes["POST /dashboard/support/ticket/:id/status"](
    { params: { id: "9" }, body, session: { user: { userId: 1, username: "Staff", permissions: ["zander.web.tickets.general"] } } },
    res
  );
  return res;
}

beforeEach(() => {
  c.update.mockReset();
  c.banner.mockReset();
});

describe("dashboard ticket status", () => {
  it("refuses a status that tickets do not have", async () => {
    for (const body of [{ status: "escalated" }, { status: "" }, {}, undefined]) {
      await setStatus(body);
    }
    expect(c.update).not.toHaveBeenCalled();
    expect(c.banner).toHaveBeenCalledTimes(4);
  });

  it("saves a real status", async () => {
    await setStatus({ status: "pending" });
    expect(c.update).toHaveBeenCalledWith(9, "pending");
  });
});
