import { describe, it, expect, vi } from "vitest";

const mockDiscussion = {
  discussionId: 42,
  title: "Draft Post",
  status: "draft",
  slug: "draft-post",
  categoryId: 1,
  createdBy: 1,
  isLocked: false,
  isSticky: false,
  isArchived: false,
  createdAt: "2026-12-01T00:00:00Z",
};

const mockCategory = { categoryId: 1, name: "General" };

const mockGetDiscussionWithCategory = vi.fn(async (id) =>
  id === 42 ? { discussion: { ...mockDiscussion }, category: mockCategory } : null
);

vi.mock("../../controllers/forumController.js", () => ({
  getAllCategoriesForAdmin: async () => ({ tree: [] }),
  getCategoryById: async () => null,
  getCategoryBySlug: async () => null,
  getRecentDiscussions: async () => ({ discussions: [] }),
  getDiscussionWithCategory: (...a) => mockGetDiscussionWithCategory(...a),
  getDiscussionPosts: async () => [],
  createDiscussion: async () => ({}),
  createReply: async () => 1,
  getPostById: async () => null,
  updateDiscussion: async () => {},
  updatePost: async () => {},
  moveDiscussion: async () => {},
  setDiscussionFlags: async () => ({}),
  deleteDiscussion: async () => {},
  publishDiscussion: vi.fn(async () => {}),
}));

vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));
vi.mock("../../lib/forums/forumLog.mjs", () => ({
  FLAG_ACTION_LABELS: {},
  flagActions: () => [],
  logForumEvent: vi.fn(),
  viaLabel: (u, s) => `${u} ${s}`,
}));
vi.mock("../../controllers/discordPunishmentController.js", () => ({
  hasActiveWebBan: async () => false,
}));
vi.mock("../../controllers/forumPollController.js", () => ({
  getPollByDiscussionId: async () => null,
}));
vi.mock("../../controllers/forumTimePollController.js", () => ({
  getTimePollByDiscussionId: async () => null,
}));

const { forumTools } = await import("../../lib/mcp/tools/forums.mjs");
const { publishDiscussion } = await import("../../controllers/forumController.js");
const { logForumEvent } = await import("../../lib/forums/forumLog.mjs");

const tool = forumTools.find((t) => t.name === "forums_publish");

const ctx = {
  user: { userId: 1, username: "tester", uuid: "abc", permissions: ["zander.web.forums"] },
};

describe("forums_publish", () => {
  it("publishes a draft discussion", async () => {
    const result = await tool.handler({ discussionId: 42 }, ctx);
    expect(result.message).toBe("Discussion published.");
    expect(publishDiscussion).toHaveBeenCalledWith(42);
    expect(result.discussion.discussionId).toBe(42);
  });

  it("logs the publish to Discord", async () => {
    await tool.handler({ discussionId: 42 }, ctx);
    expect(logForumEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "create", title: "Discussion Published" })
    );
  });

  it("rejects a non-draft discussion", async () => {
    mockGetDiscussionWithCategory.mockResolvedValueOnce({
      discussion: { ...mockDiscussion, status: "published" },
      category: mockCategory,
    });
    await expect(tool.handler({ discussionId: 42 }, ctx)).rejects.toThrow("not a draft");
  });

  it("refuses to publish someone else's draft", async () => {
    publishDiscussion.mockClear();
    const other = { user: { ...ctx.user, userId: 2 } };
    await expect(tool.handler({ discussionId: 42 }, other)).rejects.toThrow("your own drafts");
    expect(publishDiscussion).not.toHaveBeenCalled();
  });

  it("lets a forum moderator publish someone else's draft", async () => {
    const moderator = { user: { ...ctx.user, userId: 2, permissions: ["zander.web.forums", "zander.forums.moderate"] } };
    const result = await tool.handler({ discussionId: 42 }, moderator);
    expect(result.message).toBe("Discussion published.");
  });

  it("rejects a non-existent discussion", async () => {
    await expect(tool.handler({ discussionId: 999 }, ctx)).rejects.toThrow("not found");
  });
});
