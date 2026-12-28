import { describe, it, expect, vi, beforeEach } from "vitest";

const c = vi.hoisted(() => ({ messagesAsStaff: null, updateStatus: vi.fn(), createMessage: vi.fn(), ticket: null }));

vi.mock("../../lib/discord/webhooks.mjs", () => ({ sendWebhookMessage: vi.fn() }));
vi.mock("../../controllers/databaseController.js", () => ({
  default: { query: (_sql, _params, cb) => cb(null, [{ username: "Opener" }]) },
}));
vi.mock("../../controllers/discordController.js", () => ({ client: {} }));
vi.mock("../../services/profileService.js", () => ({ getUserPunishments: async () => ({}) }));
vi.mock("../../controllers/discordPunishmentController.js", () => ({ getDiscordPunishmentsForProfile: async () => [], getWebPunishments: async () => [] }));
vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));
vi.mock("../../controllers/supportTicketController.js", () => ({
  createSupportTicketMessage: (...a) => c.createMessage(...a),
  getAllTickets: async () => [],
  getSupportCategories: async () => [{ categoryId: 1, name: "Appeals" }, { categoryId: 2, name: "General" }],
  getTicketById: async () => c.ticket,
  getTicketMessages: async (_id, asStaff) => { c.messagesAsStaff = asStaff; return []; },
  getTicketParticipants: async () => ({ users: [{ userId: 5 }], groups: [] }),
  syncParticipantsForMessage: async () => {},
  updateTicketStatus: (...a) => c.updateStatus(...a),
  notifyTicketStatusChange: async () => {},
  deleteTicketChannel: async () => {},
  recreateTicketChannel: async () => {},
}));

const { moderationTools } = await import("../../lib/mcp/tools/moderation.mjs");
const tool = (name) => moderationTools.find((t) => t.name === name);

// A staff member who may work General tickets, but is only a participant on
// this one, which is in Appeals.
const helper = {
  userId: 5, username: "Helper", uuid: "u-5", isStaff: true, ranks: [],
  permissions: ["zander.web.tickets", "zander.web.tickets.general"],
};

beforeEach(() => {
  c.messagesAsStaff = null;
  c.updateStatus.mockReset();
  c.createMessage.mockReset();
  c.ticket = { ticketId: 9, userId: 3, categoryId: 1, title: "Appeal #4", status: "open", isLocked: 0 };
});

describe("ticket tools for staff without access to the ticket's category", () => {
  it("do not show internal notes", async () => {
    await tool("tickets_get").handler({ ticketId: 9 }, { user: helper });
    expect(c.messagesAsStaff).toBe(false);
  });

  it("do not change the status", async () => {
    await expect(tool("tickets_set_status").handler({ ticketId: 9, status: "closed" }, { user: helper })).rejects.toThrow("Only staff");
    expect(c.updateStatus).not.toHaveBeenCalled();
  });

  it("do not add internal notes or reply to a locked ticket", async () => {
    await expect(tool("tickets_reply").handler({ ticketId: 9, message: "note", internal: true }, { user: helper })).rejects.toThrow("Only staff");
    c.ticket.isLocked = 1;
    await expect(tool("tickets_reply").handler({ ticketId: 9, message: "hello" }, { user: helper })).rejects.toThrow("locked");
    expect(c.createMessage).not.toHaveBeenCalled();
  });

  it("still show internal notes to staff who can work that category", async () => {
    const appeals = { ...helper, permissions: ["zander.web.tickets", "zander.web.tickets.appeals"] };
    await tool("tickets_get").handler({ ticketId: 9 }, { user: appeals });
    expect(c.messagesAsStaff).toBe(true);
  });
});
