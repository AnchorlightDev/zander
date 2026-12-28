import { describe, it, expect, vi, beforeEach } from "vitest";

// The MCP forum tools must apply the website's rules: the category's view
// permission, draft privacy, the web ban, and the reply rules.

const s = vi.hoisted(() => ({
  discussions: {},
  posts: {},
  banned: false,
  createReply: null,
  createDiscussion: null,
}));

const CATEGORIES = {
  1: { categoryId: 1, name: "General", slug: "general", viewPermission: null, postPermission: null },
  2: { categoryId: 2, name: "Management", slug: "management", viewPermission: "zander.web.forums.management", postPermission: null },
  3: { categoryId: 3, name: "News", slug: "news", viewPermission: null, postPermission: "zander.forums.news.post" },
};

vi.mock("../../controllers/forumController.js", () => ({
  getAllCategoriesForAdmin: async () => ({ tree: Object.values(CATEGORIES) }),
  getCategoryById: async (id) => CATEGORIES[id] || null,
  getCategoryBySlug: async (slug) => Object.values(CATEGORIES).find((c) => c.slug === slug) || null,
  getRecentDiscussions: async ({ categoryIds }) => ({
    discussions: Object.values(s.discussions).filter((d) => categoryIds.includes(d.categoryId) && d.status === "published"),
  }),
  getDiscussionWithCategory: async (id) =>
    s.discussions[id] ? { discussion: { ...s.discussions[id] }, category: CATEGORIES[s.discussions[id].categoryId] } : null,
  getDiscussionPosts: async (id) => Object.values(s.posts).filter((p) => p.discussionId === id),
  getPostById: async (id) => s.posts[id] || null,
  createDiscussion: (...a) => s.createDiscussion(...a),
  createReply: (...a) => s.createReply(...a),
  updateDiscussion: async () => {},
  updatePost: async () => {},
  moveDiscussion: async () => {},
  setDiscussionFlags: async () => ({}),
  deleteDiscussion: async () => {},
  publishDiscussion: async () => {},
}));
vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));
vi.mock("../../lib/forums/forumLog.mjs", () => ({
  FLAG_ACTION_LABELS: {},
  flagActions: () => [],
  logForumEvent: () => {},
  viaLabel: (u, x) => `${u} ${x}`,
}));
vi.mock("../../controllers/discordPunishmentController.js", () => ({
  hasActiveWebBan: async () => s.banned,
}));
vi.mock("../../controllers/forumPollController.js", () => ({
  getPollByDiscussionId: async () => ({ question: "Secret?", isOpen: true, totalVotes: 0, options: [] }),
}));
vi.mock("../../controllers/forumTimePollController.js", () => ({
  getTimePollByDiscussionId: async () => ({ question: "When?", slots: [], respondents: [], best: [] }),
}));

const { forumTools } = await import("../../lib/mcp/tools/forums.mjs");
const tool = (name) => forumTools.find((t) => t.name === name);

const staff = (userId, extra = []) => ({
  user: { userId, username: `user${userId}`, uuid: "u", permissions: ["zander.web.forums", ...extra] },
});
const thread = (discussionId, extra = {}) => ({
  discussionId, title: `Thread ${discussionId}`, slug: `thread-${discussionId}`, categoryId: 1,
  createdBy: 1, status: "published", isLocked: 0, isArchived: 0, ...extra,
});

beforeEach(() => {
  s.banned = false;
  s.discussions = {
    10: thread(10),
    20: thread(20, { categoryId: 2 }),
    30: thread(30, { status: "draft" }),
    31: thread(31, { status: "scheduled" }),
    40: thread(40, { isArchived: 1 }),
  };
  s.posts = {
    100: { postId: 100, discussionId: 10, userId: 1, isOriginal: 1, content: "<p>Hello</p>" },
    200: { postId: 200, discussionId: 20, userId: 1, isOriginal: 1, content: "<p>Staff only</p>" },
    300: { postId: 300, discussionId: 30, userId: 1, isOriginal: 1, content: "<p>Not ready</p>" },
  };
  s.createReply = vi.fn(async () => 999);
  s.createDiscussion = vi.fn(async (row) => ({ discussionId: 77, slug: "new", ...row }));
});

describe("forums_get_discussion", () => {
  const read = tool("forums_get_discussion");

  it("reads a public discussion", async () => {
    const out = await read.handler({ discussionId: 10 }, staff(5));
    expect(out.posts[0].text).toBe("Hello");
  });

  it("hides a discussion in a category the caller cannot view", async () => {
    await expect(read.handler({ discussionId: 20 }, staff(5))).rejects.toThrow("not found");
  });

  it("shows it to someone who holds the category's view node", async () => {
    const out = await read.handler({ discussionId: 20 }, staff(5, ["zander.web.forums.management"]));
    expect(out.posts[0].text).toBe("Staff only");
  });

  it("hides someone else's draft or scheduled discussion", async () => {
    await expect(read.handler({ discussionId: 30 }, staff(5))).rejects.toThrow("not found");
    await expect(read.handler({ discussionId: 31 }, staff(5))).rejects.toThrow("not found");
  });

  it("shows a draft to its author and to a moderator", async () => {
    expect((await read.handler({ discussionId: 30 }, staff(1))).posts[0].text).toBe("Not ready");
    expect((await read.handler({ discussionId: 30 }, staff(5, ["zander.forums.moderate"]))).posts[0].text).toBe("Not ready");
  });
});

describe("forum poll readers", () => {
  it("hide polls on discussions the caller cannot open", async () => {
    await expect(tool("forums_get_poll").handler({ discussionId: 20 }, staff(5))).rejects.toThrow("not found");
    await expect(tool("forums_get_poll").handler({ discussionId: 30 }, staff(5))).rejects.toThrow("not found");
    await expect(tool("forums_get_time_poll").handler({ discussionId: 20 }, staff(5))).rejects.toThrow("not found");
    await expect(tool("forums_get_time_poll").handler({ discussionId: 30 }, staff(5))).rejects.toThrow("not found");
  });

  it("still read a public discussion's polls", async () => {
    expect((await tool("forums_get_poll").handler({ discussionId: 10 }, staff(5))).poll.question).toBe("Secret?");
    expect((await tool("forums_get_time_poll").handler({ discussionId: 10 }, staff(5))).timePoll.question).toBe("When?");
  });
});

describe("forums_list_discussions", () => {
  it("leaves out categories the caller cannot view", async () => {
    const ids = (await tool("forums_list_discussions").handler({}, staff(5))).map((d) => d.discussionId);
    expect(ids).toContain(10);
    expect(ids).not.toContain(20);
  });

  it("refuses a named category the caller cannot view", async () => {
    await expect(tool("forums_list_discussions").handler({ category: "management" }, staff(5))).rejects.toThrow("No forum category");
  });
});

describe("forums_reply", () => {
  const reply = tool("forums_reply");

  it("posts a reply on a public discussion", async () => {
    const out = await reply.handler({ discussionId: 10, content: "Hi", replyToPostId: 100 }, staff(5));
    expect(out.postId).toBe(999);
    expect(s.createReply).toHaveBeenCalledTimes(1);
  });

  it("refuses when the caller is web banned", async () => {
    s.banned = true;
    await expect(reply.handler({ discussionId: 10, content: "Hi" }, staff(5))).rejects.toThrow("banned");
    expect(s.createReply).not.toHaveBeenCalled();
  });

  it("refuses a category the caller cannot view", async () => {
    await expect(reply.handler({ discussionId: 20, content: "Hi" }, staff(5))).rejects.toThrow("not found");
    expect(s.createReply).not.toHaveBeenCalled();
  });

  it("refuses a draft, even for its author", async () => {
    await expect(reply.handler({ discussionId: 30, content: "Hi" }, staff(5))).rejects.toThrow("not found");
    await expect(reply.handler({ discussionId: 30, content: "Hi" }, staff(1))).rejects.toThrow("not published");
    expect(s.createReply).not.toHaveBeenCalled();
  });

  it("refuses an archived discussion unless the caller moderates", async () => {
    await expect(reply.handler({ discussionId: 40, content: "Hi" }, staff(5))).rejects.toThrow("archived");
    expect(s.createReply).not.toHaveBeenCalled();
    const out = await reply.handler({ discussionId: 40, content: "Hi" }, staff(5, ["zander.forums.moderate"]));
    expect(out.postId).toBe(999);
  });

  it("refuses a replyToPostId from another discussion", async () => {
    await expect(reply.handler({ discussionId: 10, content: "Hi", replyToPostId: 200 }, staff(5))).rejects.toThrow("not in discussion");
    await expect(reply.handler({ discussionId: 10, content: "Hi", replyToPostId: 12345 }, staff(5))).rejects.toThrow("not in discussion");
    expect(s.createReply).not.toHaveBeenCalled();
  });
});

describe("forums_create_discussion", () => {
  const create = tool("forums_create_discussion");

  it("posts in a category the caller can use", async () => {
    const out = await create.handler({ category: "general", title: "T", content: "Body" }, staff(5));
    expect(out.discussion.discussionId).toBe(77);
  });

  it("refuses when the caller is web banned", async () => {
    s.banned = true;
    await expect(create.handler({ category: "general", title: "T", content: "Body" }, staff(5))).rejects.toThrow("banned");
    expect(s.createDiscussion).not.toHaveBeenCalled();
  });

  it("refuses a category the caller cannot view", async () => {
    await expect(create.handler({ category: "management", title: "T", content: "Body" }, staff(5))).rejects.toThrow("No forum category");
    expect(s.createDiscussion).not.toHaveBeenCalled();
  });

  it("refuses a category the caller cannot post in, unless they moderate", async () => {
    await expect(create.handler({ category: "news", title: "T", content: "Body" }, staff(5))).rejects.toThrow("permission to post");
    expect(s.createDiscussion).not.toHaveBeenCalled();
    const out = await create.handler({ category: "news", title: "T", content: "Body" }, staff(5, ["zander.forums.moderate"]));
    expect(out.discussion.discussionId).toBe(77);
  });
});
