import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@sapphire/framework", () => ({
  Command: class {
    constructor(context, options) {
      this.context = context;
      this.options = options;
    }
  },
}));

const c = vi.hoisted(() => ({
  permissions: [],
  setEscalation: vi.fn(),
  setStatus: vi.fn(),
}));

vi.mock("../../lib/discord/ticketFlow.mjs", () => ({ startTicketFlow: vi.fn() }));
vi.mock("../../controllers/supportTicketController.js", () => {
  const names = [
    "addTicketGroupParticipant", "addTicketUserParticipant", "applyTicketParticipantPermissions",
    "removeTicketGroupParticipant", "removeTicketUserParticipant", "removeTicketParticipantPermissions",
    "createUnlinkedUser", "createSupportTicket", "createSupportTicketMessage", "ensureUncategorisedCategory",
    "setTicketLockState", "deleteTicketChannel",
  ];
  return {
    ...Object.fromEntries(names.map((name) => [name, vi.fn()])),
    getTicketDetailsByChannel: async () => ({ ticketId: 5, categoryId: 2 }),
    getCategoryPermissions: async () => ["role-staff"],
    getUserIdByDiscordId: async () => 7,
    setTicketEscalationState: c.setEscalation,
    updateTicketStatus: c.setStatus,
  };
});
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class {
    async byDiscordId() { return { userId: 7 }; }
  },
  getUserPermissions: async () => c.permissions,
}));

const { SupportCommand } = await import("../../commands/support.mjs");

// A category staff member (holds the category's Discord role) running
// /ticket status in a ticket channel.
async function runStatus(state) {
  const interaction = {
    options: { getSubcommand: () => "status", getString: () => state },
    deferReply: vi.fn(),
    editReply: vi.fn(),
    user: { id: "111111111111111111", tag: "staff#0001" },
    client: {},
    channel: { id: "222222222222222222", send: vi.fn() },
    guild: {
      members: {
        fetch: async () => ({
          permissions: { has: () => false },
          roles: { cache: [{ id: "role-staff" }] },
        }),
      },
    },
  };
  await new SupportCommand({}, {})._handleSubcommand(interaction);
  return interaction.editReply.mock.lastCall[0].content;
}

describe("/ticket status escalation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    c.permissions = [];
  });

  it.each(["escalated", "deescalated"])("refuses %s without the escalate permission", async (state) => {
    const reply = await runStatus(state);
    expect(c.setEscalation).not.toHaveBeenCalled();
    expect(reply).toMatch(/escalation permission/);
  });

  it("escalates for staff who hold the escalate permission", async () => {
    c.permissions = ["zander.web.ticket.escalate"];
    await runStatus("escalated");
    expect(c.setEscalation).toHaveBeenCalledWith(5, true);
  });

  it("still lets category staff change the ordinary status", async () => {
    await runStatus("pending");
    expect(c.setStatus).toHaveBeenCalledWith(5, "pending");
  });
});
