import { describe, it, expect, vi, beforeEach } from "vitest";

// Poll votes, time poll responses and mutes on a draft or scheduled thread
// are only for the people who can open it (its author and moderators), and a
// new poll keeps each option's picture when a blank option is posted.

const s = vi.hoisted(() => ({
  discussion: null,
  castVote: null,
  changeVote: null,
  submitAvailability: null,
  setMuted: null,
  createPoll: null,
  banner: null,
}));

const CATEGORY = { categoryId: 1, name: "General", slug: "general", viewPermission: null, postPermission: null };

vi.mock("../../controllers/forumController.js", async () => {
  const names = [
    "getCategoriesForUser", "getDiscussionPosts", "updateDiscussion", "deleteDiscussion", "createReply",
    "updatePost", "deletePost", "getPostById", "getRecentDiscussions", "getCategoryDiscussions",
    "setDiscussionFlags", "getPostRevisions", "moveDiscussion", "getAllCategoriesForAdmin",
    "incrementDiscussionViews", "getUserDraftDiscussions", "getScheduledDiscussions", "publishDiscussion",
    "searchDiscussions", "isDiscussionMuted", "findMentionedUsers", "suggestMentions",
  ];
  return {
    ...Object.fromEntries(names.map((name) => [name, vi.fn(async () => [])])),
    getCategoryBySlug: async () => CATEGORY,
    getDiscussionWithCategory: async () => (s.discussion ? { discussion: s.discussion, category: CATEGORY } : null),
    createDiscussion: async (row) => ({ discussionId: 90, slug: "new-thread", ...row }),
    setDiscussionMuted: (...a) => s.setMuted(...a),
    forumViewerPermissions: (req) => [...(req.session?.user?.permissions || []), ...(req.session?.user ? ["@authenticated"] : [])],
    permissionMatch: (permissions, node) => !node || permissions.includes(node) || permissions.includes("*"),
  };
});
vi.mock("../../controllers/forumPollController.js", () => ({
  validatePollInput: () => [],
  createPoll: (...a) => s.createPoll(...a),
  getPollByDiscussionId: async () => ({ pollId: 7 }),
  castVote: (...a) => s.castVote(...a),
  changeVote: (...a) => s.changeVote(...a),
}));
vi.mock("../../controllers/forumTimePollController.js", () => ({
  createTimePoll: vi.fn(),
  getTimePollByDiscussionId: async () => ({ timePollId: 8 }),
  submitAvailability: (...a) => s.submitAvailability(...a),
  updateTimePollMeta: vi.fn(),
  changeTimePollSlotSize: vi.fn(),
}));
vi.mock("../../controllers/notificationController.js", () => ({
  getNotificationSummary: vi.fn(), markForumNotificationsRead: vi.fn(),
}));
vi.mock("../../controllers/userController.js", () => ({ UserGetter: class {} }));
vi.mock("../../services/rankMetaService.js", () => ({
  getGroupsGrantingPermission: vi.fn(), getDonatorRankSlugs: vi.fn(), getRankMetaMap: vi.fn(),
}));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: async () => null }));
vi.mock("../../lib/forums/forumLog.mjs", () => ({ sendForumLog: vi.fn(), stripHtmlAndTruncate: () => "" }));
vi.mock("../../controllers/discordPunishmentController.js", () => ({ hasActiveWebBan: async () => false }));
vi.mock("../../controllers/forumReactionController.js", () => ({
  addReaction: vi.fn(), getPostEmojiKeys: vi.fn(), getReactionSummaries: vi.fn(), hasReaction: vi.fn(), removeReaction: vi.fn(),
}));
vi.mock("../../controllers/forumBridgeController.js", () => ({ getBridgeByCategoryId: vi.fn() }));
vi.mock("../../lib/rateLimiter.mjs", () => ({ checkRateLimit: () => true }));
vi.mock("../../lib/userRateLimit.mjs", () => ({ allowUserAction: () => true }));
vi.mock("../../api/common.js", () => ({
  getGlobalImage: async () => null,
  isFeatureWebRouteEnabled: async () => true,
  isLoggedIn: (req) => Boolean(req.session?.user),
  setBannerCookie: (...a) => s.banner(...a),
  internalApiHeaders: () => ({}),
}));

const { default: forumRoutes } = await import("../../routes/forumRoutes.js");

const routes = {};
const app = {
  get: (path, handler) => { routes[`GET ${path}`] = handler; },
  post: (path, handler) => { routes[`POST ${path}`] = handler; },
  view: async () => "html",
};
forumRoutes(app, null, null, null, {}, null, { forums: true }, {});

const member = (userId, permissions = []) => ({ userId, username: `user${userId}`, uuid: "u", permissions });

async function call(route, user, body = {}, params = { discussionId: "30" }) {
  const res = { redirect: vi.fn(), send: vi.fn(), header: vi.fn(() => res), status: vi.fn(() => res) };
  await routes[route]({ session: { user }, params, body, query: {}, headers: {}, url: "/" }, res);
  return res;
}

beforeEach(() => {
  s.discussion = { discussionId: 30, slug: "secret-plans", createdBy: 1, status: "draft", isLocked: 0, isArchived: 0 };
  s.castVote = vi.fn(async () => {});
  s.changeVote = vi.fn(async () => {});
  s.submitAvailability = vi.fn(async () => {});
  s.setMuted = vi.fn(async () => {});
  s.createPoll = vi.fn(async () => {});
  s.banner = vi.fn();
});

const VOTE = "POST /forums/discussion/:discussionId/poll/vote";
const CHANGE = "POST /forums/discussion/:discussionId/poll/vote/change";
const RESPOND = "POST /forums/discussion/:discussionId/timepoll/respond";
const MUTE = "POST /forums/discussion/:discussionId/mute";

describe.each(["draft", "scheduled"])("a %s discussion", (status) => {
  beforeEach(() => { s.discussion.status = status; });

  it("does not take a poll vote from someone who cannot open it", async () => {
    const res = await call(VOTE, member(5), { optionId: "1" });
    expect(s.castVote).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith("/forums");
    expect(s.banner).toHaveBeenCalledWith("danger", "Discussion not found.", res);

    await call(CHANGE, member(5), { optionId: "1" });
    expect(s.changeVote).not.toHaveBeenCalled();
  });

  it("does not take a time poll response from someone who cannot open it", async () => {
    const res = await call(RESPOND, member(5), { marks: "[]", respondentTimeZone: "UTC" });
    expect(s.submitAvailability).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith("/forums");
  });

  it("does not let someone who cannot open it mute it", async () => {
    const res = await call(MUTE, member(5), { muted: "1" });
    expect(s.setMuted).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith("/forums");
  });

  it("still works for its author and for a moderator", async () => {
    await call(VOTE, member(1), { optionId: "1" });
    expect(s.castVote).toHaveBeenCalledWith(7, 1, [1]);
    await call(RESPOND, member(9, ["zander.forums.moderate"]), { marks: "[]", respondentTimeZone: "UTC" });
    expect(s.submitAvailability).toHaveBeenCalledTimes(1);
    await call(MUTE, member(1), { muted: "1" });
    expect(s.setMuted).toHaveBeenCalledWith(30, 1, true);
  });
});

describe("a published discussion", () => {
  beforeEach(() => { s.discussion.status = "published"; });

  it("takes votes, responses and mutes from any member who can view it", async () => {
    const res = await call(VOTE, member(5), { optionId: "2" });
    expect(s.castVote).toHaveBeenCalledWith(7, 5, [2]);
    expect(res.redirect).toHaveBeenCalledWith("/forums/discussion/30/secret-plans");
    await call(RESPOND, member(5), { marks: "[]", respondentTimeZone: "UTC" });
    expect(s.submitAvailability).toHaveBeenCalledTimes(1);
    await call(MUTE, member(5), { muted: "1" });
    expect(s.setMuted).toHaveBeenCalledWith(30, 5, true);
  });
});

describe("creating a poll with a blank option", () => {
  it("keeps each picture with its own option", async () => {
    await call(
      "POST /forums/category/:slug",
      member(5),
      {
        title: "Which build?",
        content: "<p>Pick one</p>",
        pollEnabled: "1",
        pollQuestion: "Which build?",
        pollOptions: ["Castle", "", "Harbour"],
        pollOptionImages: ["https://img.example/castle.png", "", "https://img.example/harbour.png"],
      },
      { slug: "general" }
    );
    expect(s.createPoll).toHaveBeenCalledTimes(1);
    const input = s.createPoll.mock.calls[0][2];
    expect(input.options).toEqual(["Castle", "Harbour"]);
    expect(input.imageUrls).toEqual(["https://img.example/castle.png", "https://img.example/harbour.png"]);
  });
});
