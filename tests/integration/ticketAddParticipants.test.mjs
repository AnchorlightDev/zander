import { describe, it, expect, vi, beforeEach } from "vitest";

const c = vi.hoisted(() => ({
  ticket: { ticketId: 5, userId: 1, categoryId: 2, title: "Inventory Glitch" },
  addUser: vi.fn(),
  addGroup: vi.fn(),
  removeUser: vi.fn(),
  setStatus: vi.fn(),
  create: vi.fn(async () => ({ ticketId: 11, channel: null })),
  categoryPermissions: vi.fn(async () => []),
  categoryName: vi.fn(async () => "Gameplay Issues"),
  view: vi.fn(async () => "html"),
}));

vi.mock("../../controllers/supportTicketController.js", async () => {
  const names = [
    "getSupportCategories", "createSupportTicketMessage", "getTicketsAccessibleByUser",
    "getTicketMessages", "removeTicketGroupParticipant",
    "applyTicketParticipantPermissions", "removeTicketParticipantPermissions", "syncParticipantsForMessage",
    "deleteTicketChannel", "recreateTicketChannel",
    "setTicketLockState", "setTicketEscalationState", "searchUsersByUsername",
    "updateTicketCategory", "ensureUncategorisedCategory",
  ];
  return {
    ...Object.fromEntries(names.map((name) => [name, vi.fn(async () => [])])),
    getTicketById: async () => c.ticket,
    getTicketParticipants: async () => ({ users: [{ userId: 3 }], groups: [{ rankSlug: "helper" }] }),
    getLuckPermRankRoles: async () => [{ id: "123456", name: "Moderator" }],
    getCategoryById: async () => ({ categoryId: 2, name: "Gameplay Issues" }),
    getUserById: async (userId) => ({ userId, username: "Target" }),
    findUserByIdentifier: async () => ({ userId: 9, username: "Target" }),
    addTicketUserParticipant: c.addUser,
    addTicketGroupParticipant: c.addGroup,
    removeTicketUserParticipant: c.removeUser,
    updateTicketStatus: c.setStatus,
    createSupportTicket: c.create,
    getCategoryPermissions: c.categoryPermissions,
    getCategoryName: c.categoryName,
  };
});
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: async () => null }));
vi.mock("../../services/profileService.js", () => ({ getUserPunishments: vi.fn() }));
vi.mock("../../lib/rateLimiter.mjs", () => ({ checkRateLimit: () => true }));
vi.mock("../../lib/userRateLimit.mjs", () => ({ allowUserAction: () => true }));
vi.mock("../../api/common.js", () => ({
  isFeatureWebRouteEnabled: async () => true,
  getGlobalImage: async () => null,
  setBannerCookie: vi.fn(),
}));

const { default: supportRoutes } = await import("../../routes/support.js");

const routes = {};
const app = {
  get: (path, handler) => { routes[`GET ${path}`] = handler; },
  post: (path, handler) => { routes[`POST ${path}`] = handler; },
  view: c.view,
};
supportRoutes(app, {}, null, null, {}, null, { support: true }, {});

const NODE = "zander.web.tickets.manageparticipants";
const member = (userId, extra = {}) => ({ userId, uuid: "u", permissions: [], ranks: [], ...extra });
const staff = member(7, { isStaff: true, permissions: ["zander.web.tickets.gameplay-issues"] });

async function call(route, user, body = {}) {
  const res = { redirect: vi.fn(), send: vi.fn(), header: vi.fn(() => res) };
  await routes[route]({ session: { user }, params: { id: "5" }, body, url: "/" }, res);
  return res;
}
const add = async (user) => {
  await call("POST /support/ticket/:id/add-user", user, { userId: "9", userIdentifier: "Target" });
  await call("POST /support/ticket/:id/add-group", user, { groupRoleId: "123456" });
};

describe("adding people to a ticket", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    c.ticket.title = "Inventory Glitch";
  });

  it.each([
    ["the opener", member(1)],
    ["an added participant", member(3)],
    ["a member of an added group", member(4, { ranks: [{ rankSlug: "helper" }] })],
    ["an unrelated member", member(8)],
    ["staff without access to the category", member(7, { isStaff: true })],
  ])("refuses %s", async (_label, user) => {
    await add(user);
    expect(c.addUser).not.toHaveBeenCalled();
    expect(c.addGroup).not.toHaveBeenCalled();
  });

  it.each([
    ["ticket staff", staff],
    ["holders of the participants node", member(8, { permissions: [NODE] })],
  ])("allows %s", async (_label, user) => {
    await add(user);
    expect(c.addUser).toHaveBeenCalledTimes(1);
    expect(c.addGroup).toHaveBeenCalledTimes(1);
  });

  it("still needs the participants node on appeals", async () => {
    c.ticket.title = "Appeal #4 - ban";
    await add(staff);
    expect(c.addUser).not.toHaveBeenCalled();
    expect(c.addGroup).not.toHaveBeenCalled();
  });

  it("shows the add controls to staff only, and lets participants leave", async () => {
    const flags = async (user) => {
      await call("GET /support/ticket/:id", user);
      const { canManageParticipants, canLeaveTicket } = c.view.mock.lastCall[1];
      return { canManageParticipants, canLeaveTicket };
    };
    expect(await flags(member(1))).toEqual({ canManageParticipants: false, canLeaveTicket: false });
    expect(await flags(member(3))).toEqual({ canManageParticipants: false, canLeaveTicket: true });
    expect(await flags(staff)).toEqual({ canManageParticipants: true, canLeaveTicket: false });
  });
});

describe("removing people from a ticket", () => {
  beforeEach(() => vi.clearAllMocks());
  const remove = (user, removeUserId) => call("POST /support/ticket/:id/remove-user", user, { removeUserId: String(removeUserId) });

  it("lets a participant leave", async () => {
    await remove(member(3), 3);
    expect(c.removeUser).toHaveBeenCalledWith(5, 3);
  });

  it("does nothing when the person is not on the ticket", async () => {
    // Has access through the "helper" group only, so there is no row to remove.
    await remove(member(4, { ranks: [{ rankSlug: "helper" }] }), 4);
    await remove(staff, 99);
    expect(c.removeUser).not.toHaveBeenCalled();
  });

  it("stops a participant removing someone else", async () => {
    await remove(member(1), 3);
    expect(c.removeUser).not.toHaveBeenCalled();
  });
});

describe("ticket form input", () => {
  beforeEach(() => vi.clearAllMocks());

  it("creates the ticket with the parsed category number, not the raw form value", async () => {
    await call("POST /support/create", member(1), { title: "Help", message: "Lost my items", category: "2abc" });
    expect(c.create).toHaveBeenCalledTimes(1);
    expect(c.create.mock.calls[0][2]).toBe(2);
    expect(c.categoryPermissions).toHaveBeenCalledWith(2);
    expect(c.categoryName).toHaveBeenCalledWith(2);
  });

  it("answers a status change with no form body instead of crashing", async () => {
    const res = await call("POST /support/ticket/:id/status", member(1), null);
    expect(c.setStatus).not.toHaveBeenCalled();
    expect(c.view).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith("/support/ticket/5");
  });
});
