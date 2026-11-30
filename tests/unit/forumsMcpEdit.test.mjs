import { describe, it, expect, vi, beforeEach } from "vitest";

const discussion = { discussionId: 39, title: "Ornament Competition", slug: "ornament", categoryId: 3, createdBy: 20 };
const posts = {
  100: { postId: 100, discussionId: 39, userId: 20, isOriginal: 1, content: "<p>Old</p>" },
  101: { postId: 101, discussionId: 39, userId: 30, isOriginal: 0, content: "<p>Reply</p>" },
};

const updateDiscussion = vi.fn(async () => {});
const updatePost = vi.fn(async () => {});
const hasActiveWebBan = vi.fn(async () => false);

vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));
vi.mock("../../controllers/discordPunishmentController.js", () => ({ hasActiveWebBan }));
vi.mock("../../controllers/forumController.js", () => ({
  getAllCategoriesForAdmin: vi.fn(),
  getCategoryById: vi.fn(),
  getCategoryBySlug: vi.fn(),
  getRecentDiscussions: vi.fn(),
  getDiscussionWithCategory: vi.fn(async (id) => (Number(id) === 39 ? { discussion, category: { name: "Events" } } : null)),
  getDiscussionPosts: vi.fn(async () => Object.values(posts)),
  getPostById: vi.fn(async (id) => posts[id] || null),
  createDiscussion: vi.fn(),
  createReply: vi.fn(),
  updateDiscussion,
  updatePost,
  moveDiscussion: vi.fn(),
  setDiscussionFlags: vi.fn(),
  deleteDiscussion: vi.fn(),
}));

const { forumTools } = await import("../../lib/mcp/tools/forums.mjs");
const edit = forumTools.find((t) => t.name === "forums_edit_post");
const read = forumTools.find((t) => t.name === "forums_get_discussion");

const author = { user: { userId: 20, permissions: ["zander.web.forums"] } };
const other = { user: { userId: 99, permissions: ["zander.web.forums"] } };
const moderator = { user: { userId: 5, permissions: ["zander.web.forums", "zander.forums.moderate"] } };

describe("forums_edit_post", () => {
  beforeEach(() => vi.clearAllMocks());

  it("edits a discussion's title and opening post in place for its author", async () => {
    const out = await edit.handler({ discussionId: 39, title: "  New title ", content: "<p>New <img src=\"/a.png\"></p>" }, author);
    expect(updateDiscussion).toHaveBeenCalledWith(39, {
      title: "New title",
      content: "<p>New <img src=\"/a.png\"></p>",
      editorUserId: 20,
    });
    expect(out.message).toBe("Discussion updated.");
    expect(out.discussion.url).toMatch(/\/forums\/discussion\/39\/ornament$/);
  });

  it("turns plain text into paragraphs and escapes it", async () => {
    await edit.handler({ discussionId: 39, content: "Line one\n\n2 < 3 & more" }, author);
    expect(updateDiscussion.mock.calls[0][1].content).toBe("<p>Line one</p><p>2 &lt; 3 &amp; more</p>");
  });

  it("changes only the title when no content is given", async () => {
    await edit.handler({ discussionId: 39, title: "Just the title" }, author);
    expect(updateDiscussion).toHaveBeenCalledWith(39, { title: "Just the title", content: undefined, editorUserId: 20 });
  });

  it("routes the opening post's postId to the discussion update", async () => {
    await edit.handler({ postId: 100, content: "Hi" }, author);
    expect(updateDiscussion).toHaveBeenCalledTimes(1);
    expect(updatePost).not.toHaveBeenCalled();
  });

  it("edits a reply through updatePost, and refuses to retitle a reply", async () => {
    await edit.handler({ postId: 101, content: "Fixed reply" }, moderator);
    expect(updatePost).toHaveBeenCalledWith(101, { content: "<p>Fixed reply</p>", editorUserId: 5 });
    await expect(edit.handler({ postId: 101, title: "x" }, moderator)).rejects.toThrow(/cannot be retitled/);
  });

  it("allows the author or a moderator, nobody else", async () => {
    await expect(edit.handler({ discussionId: 39, content: "x" }, other)).rejects.toThrow(/zander\.forums\.moderate/);
    await expect(edit.handler({ postId: 101, content: "x" }, author)).rejects.toThrow(/your own posts/);
    await edit.handler({ discussionId: 39, content: "x" }, moderator);
    expect(updateDiscussion).toHaveBeenCalledTimes(1);
  });

  it("refuses banned users, empty edits and mismatched ids", async () => {
    hasActiveWebBan.mockResolvedValueOnce(true);
    await expect(edit.handler({ discussionId: 39, content: "x" }, author)).rejects.toThrow(/banned/);
    await expect(edit.handler({ discussionId: 39 }, author)).rejects.toThrow(/Nothing to change/);
    await expect(edit.handler({ discussionId: 39, content: "   " }, author)).rejects.toThrow(/cannot be empty/);
    await expect(edit.handler({ discussionId: 39, title: " " }, author)).rejects.toThrow(/title cannot be empty/);
    await expect(edit.handler({}, author)).rejects.toThrow(/discussionId or a postId/);
    await expect(edit.handler({ discussionId: 40, postId: 101, content: "x" }, author)).rejects.toThrow(/not in discussion/);
    await expect(edit.handler({ postId: 555, content: "x" }, author)).rejects.toThrow(/not found/);
    expect(updateDiscussion).not.toHaveBeenCalled();
    expect(updatePost).not.toHaveBeenCalled();
  });
});

describe("forums_get_discussion includeHtml", () => {
  it("returns stored HTML only when asked", async () => {
    const plain = await read.handler({ discussionId: 39 });
    expect(plain.posts[0].html).toBeUndefined();
    const withHtml = await read.handler({ discussionId: 39, includeHtml: true });
    expect(withHtml.posts[0]).toMatchObject({ postId: 100, text: "Old", html: "<p>Old</p>" });
  });
});
