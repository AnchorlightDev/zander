import { describe, it, expect, vi, beforeEach } from "vitest";

const c = vi.hoisted(() => ({
  ticket: { ticketId: 5, userId: 1, categoryId: 2, title: "Inventory Glitch" },
  addUser: vi.fn(),
  addGroup: vi.fn(),
  view: vi.fn(async () => "html"),
}));

vi.mock("../../controllers/supportTicketController.js", async () => {
  const names = [
    "getSupportCategories", "createSupportTicket", "createSupportTicketMessage", "getTicketsAccessibleByUser",
    "getTicketMessages", "removeTicketUserParticipant", "removeTicketGroupParticipant",
    "applyTicketParticipantPermissions", "removeTicketParticipantPermissions", "syncParticipantsForMessage",
    "updateTicketStatus", "deleteTicketChannel", "recreateTicketChannel", "getCategoryName",
    "getCategoryPermissions", "setTicketLockState", "setTicketEscalationState", "searchUsersByUsername",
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
  };
});
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: async () => null }));
vi.mock("../../services/profileService.js", () => ({ getUserPunishments: vi.fn() }));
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
