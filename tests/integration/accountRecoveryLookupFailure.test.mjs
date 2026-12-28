import { describe, it, expect, vi } from "vitest";

const c = vi.hoisted(() => ({ targetPermissions: [], fetch: vi.fn() }));
vi.mock("../../api/common.js", () => ({
  getGlobalImage: vi.fn(), hasPermission: async () => true, generateLog: async () => {}, internalApiHeaders: () => ({}),
}));
vi.mock("../../services/userTicketService.js", () => ({ canViewUserTickets: vi.fn(), getStaffUserTickets: vi.fn() }));
vi.mock("../../controllers/twoFactorController.js", () => ({ disableTwoFactor: vi.fn(), getTwoFactor: vi.fn() }));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: vi.fn() }));
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class { async byUserId(id) { return { userId: id, username: "Target" }; } },
  getUserPermissions: async () => c.targetPermissions,
}));

const { default: dashboardUsersRoute } = await import("../../routes/dashboard/users.js");

const routes = {};
dashboardUsersRoute(
  { get: (p, h) => { routes[`GET ${p}`] = h; }, post: (p, h) => { routes[`POST ${p}`] = h; } },
  (...a) => c.fetch(...a), {}, {}, {}, {}
);

async function resetPassword() {
  const res = {
    statusCode: 200, payload: null,
    status(code) { this.statusCode = code; return this; },
    send(payload) { this.payload = payload; return this; },
  };
  c.fetch.mockReset().mockResolvedValue({ status: 200, text: async () => JSON.stringify({ success: true }) });
  await routes["POST /dashboard/users/:userId/reset-password"](
    { params: { userId: "2" }, session: { user: { userId: 1, username: "Helper", permissions: ["zander.web.users.manage"] } } },
    res
  );
  return res;
}

describe("staff password reset", () => {
  it("is allowed for an account that holds nothing the staff member lacks", async () => {
    c.targetPermissions = [];
    const res = await resetPassword();
    expect(res.statusCode).toBe(200);
    expect(c.fetch).toHaveBeenCalled();
  });

  it("is refused when the account's permissions could not be read", async () => {
    c.targetPermissions = Object.assign([], { lookupFailed: true });
    const res = await resetPassword();
    expect(res.statusCode).toBe(403);
    expect(c.fetch).not.toHaveBeenCalled();
  });
});
