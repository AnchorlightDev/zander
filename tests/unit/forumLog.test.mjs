import { describe, it, expect, vi, beforeEach } from "vitest";

// Capture what would be posted to the forum log webhook.
const sent = [];
vi.mock("../../lib/discord/webhooks.mjs", () => ({
  sendWebhookMessage: (_hook, embed) => sent.push(embed.getJSON().embeds[0]),
}));

const config = { discord: { webhooks: { forumLog: "https://discord.com/api/webhooks/1/x" } } };
vi.mock("module", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createRequire: () => () => config };
});

const discussion = { createdBy: 10, discussionId: 39, slug: "ornaments", title: "Ornament Competition", isLocked: true, isArchived: true, isSticky: false };
const found = { discussion, category: { name: "Events" } };

vi.mock("../../controllers/forumController.js", () => ({
  getDiscussionWithCategory: vi.fn(async (id) => (id === 39 ? found : null)),
  setDiscussionFlags: vi.fn(async (_id, flags) => ({ ...discussion, ...flags })),
  moveDiscussion: vi.fn(async () => {}),
  deleteDiscussion: vi.fn(async () => {}),
  createReply: vi.fn(async () => 501),
  getCategoryById: vi.fn(async (id) => (id === 3 ? { categoryId: 3, name: "Competitions" } : null)),
  getCategoryBySlug: vi.fn(async () => null),
  getAllCategoriesForAdmin: vi.fn(async () => ({ tree: [] })),
  publishDiscussion: vi.fn(async () => {}),
}));
vi.mock("../../controllers/databaseController.js", () => ({
  prisma: {
    forumDiscussions: { findUnique: vi.fn(async () => ({ ...discussion, categoryId: 7, status: "draft" })) },
    forumCategories: { findUnique: vi.fn(async () => ({ name: "Competitions" })) },
    users: { findUnique: vi.fn(async () => ({ username: "Steve", uuid: "abc" })) },
  },
}));
vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));
vi.mock("../../controllers/discordPunishmentController.js", () => ({ hasActiveWebBan: async () => false }));

const { flagActions, logForumEvent } = await import("../../lib/forums/forumLog.mjs");
const { forumTools } = await import("../../lib/mcp/tools/forums.mjs");
const setFlagsAction = await import("../../lib/scheduler/actions/forum_set_flags.mjs");
const moveAction = await import("../../lib/scheduler/actions/forum_move.mjs");
const publishAction = await import("../../lib/scheduler/actions/forum_publish.mjs");

const tool = (name) => forumTools.find((t) => t.name === name);
const ctx = { user: { userId: 5, username: "Ben", uuid: "u-5", permissions: ["zander.web.forums", "zander.forums.moderate"] } };
const field = (embed, name) => embed.fields.find((f) => f.name === name)?.value;

beforeEach(() => {
  sent.length = 0;
  process.env.siteAddress = "https://example.test";
});

describe("forum log helpers", () => {
  it("maps flag changes to the website's action names", () => {
    expect(flagActions({ isLocked: false, isArchived: false })).toEqual(["unlock", "unarchive"]);
    expect(flagActions({ isSticky: true })).toEqual(["sticky"]);
  });

  it("builds an embed with a link, the actor and a content snippet", () => {
    logForumEvent({ action: "edit", title: "Discussion Edited", discussion, actor: "Ben (via MCP)", content: "<p>Hello <b>there</b></p>" });
    expect(sent[0]).toMatchObject({ title: "Discussion Edited", url: "https://example.test/forums/discussion/39/ornaments" });
    expect(field(sent[0], "Action By")).toBe("Ben (via MCP)");
    expect(field(sent[0], "Content")).toBe("Hello there");
  });

  it("sends nothing without a webhook", () => {
    const saved = config.discord.webhooks.forumLog;
    config.discord.webhooks.forumLog = "";
    logForumEvent({ action: "edit", title: "x", discussion, actor: "a" });
    config.discord.webhooks.forumLog = saved;
    expect(sent).toHaveLength(0);
  });
});

describe("MCP forum tools log their changes", () => {
  it("logs only the flags that actually change, marked as via MCP", async () => {
    await tool("forums_set_flags").handler({ discussionId: 39, locked: false, archived: false, pinned: false }, ctx);
    expect(sent.map((e) => e.title)).toEqual(["Discussion Unlocked", "Discussion Unarchived"]);
    expect(field(sent[0], "Action By")).toBe("Ben (via MCP)");
  });

  it("logs replies, moves and deletes", async () => {
    discussion.isLocked = false;
    await tool("forums_reply").handler({ discussionId: 39, content: "Good luck all" }, ctx);
    discussion.isLocked = true;
    expect(sent[0]).toMatchObject({ title: "New Reply Posted", url: "https://example.test/forums/discussion/39/ornaments#post-501" });
    await tool("forums_move").handler({ discussionId: 39, category: "3" }, ctx);
    expect(sent[1].description).toMatch(/from Events to Competitions/);
    await tool("forums_delete").handler({ discussionId: 39 }, ctx);
    expect(sent[2]).toMatchObject({ title: "Discussion Deleted" });
    expect(sent[2].url).toBeUndefined();
  });
});

describe("scheduler forum actions log their changes", () => {
  it("names the job as the actor", async () => {
    await setFlagsAction.run({ discussionId: 39, archived: false, locked: false }, { job: { id: 56 } });
    expect(sent.map((e) => e.title)).toEqual(["Discussion Unlocked", "Discussion Unarchived"]);
    expect(field(sent[0], "Action By")).toBe("Scheduler (job 56)");
  });

  it("logs a move and a publish", async () => {
    await moveAction.run({ discussionId: 39, categoryId: 3 }, { job: { id: 63 } });
    expect(sent[0]).toMatchObject({ title: "Discussion Moved" });
    expect(field(sent[0], "Moved By")).toBe("Scheduler (job 63)");
    await publishAction.run({ discussionId: 39 }, { job: { id: 63 } });
    expect(sent[1]).toMatchObject({ title: "New Discussion Created" });
    expect(field(sent[1], "Author")).toBe("Steve (published by scheduler job 63)");
  });
});
