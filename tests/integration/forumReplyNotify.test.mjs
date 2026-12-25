import { beforeEach, describe, expect, it, vi } from "vitest";

const forum = { getReplyForNotification: vi.fn(), getReplyRecipients: vi.fn(), getMentionRecipients: vi.fn(), getOpeningPost: vi.fn() };
const notifications = { createNotificationsForUsers: vi.fn(), refreshUnreadForumNotifications: vi.fn() };
const getUserPermissions = vi.fn();

vi.mock("../../controllers/forumController.js", () => ({
  getReplyForNotification: (...args) => forum.getReplyForNotification(...args),
  getReplyRecipients: (...args) => forum.getReplyRecipients(...args),
  getMentionRecipients: (...args) => forum.getMentionRecipients(...args),
  getOpeningPost: (...args) => forum.getOpeningPost(...args),
  permissionMatch: (permissions, node) => permissions.includes(node),
}));
vi.mock("../../controllers/notificationController.js", () => ({
  createNotificationsForUsers: (...args) => notifications.createNotificationsForUsers(...args),
  refreshUnreadForumNotifications: (...args) => notifications.refreshUnreadForumNotifications(...args),
}));
vi.mock("../../controllers/userController.js", () => ({ getUserPermissions: (...args) => getUserPermissions(...args) }));

const { notifyMentions, notifyReply } = await import("../../lib/forums/forumReplyNotify.mjs");

const reply = { postId: 9, userId: 1, isOriginal: 0, discussionId: 4, title: "Iron farm", status: "published", viewPermission: null, author: "Alex" };
const notifiedUsers = () => notifications.createNotificationsForUsers.mock.calls.flatMap(([ids]) => ids);

describe("forum reply notifications", () => {
  beforeEach(() => {
    forum.getReplyForNotification.mockReset().mockResolvedValue(reply);
    forum.getReplyRecipients.mockReset().mockResolvedValue([{ userId: 2 }, { userId: 3 }]);
    forum.getMentionRecipients.mockReset().mockResolvedValue([]);
    forum.getOpeningPost.mockReset().mockResolvedValue({ postId: 9 });
    notifications.createNotificationsForUsers.mockReset().mockResolvedValue(1);
    notifications.refreshUnreadForumNotifications.mockReset().mockResolvedValue(new Set());
    getUserPermissions.mockReset().mockResolvedValue([]);
  });

  it("notifies everyone else in the discussion, linking to the reply", async () => {
    await notifyReply({ postId: 9 });
    expect(forum.getReplyRecipients).toHaveBeenCalledWith(4, 1);
    expect(notifications.createNotificationsForUsers).toHaveBeenCalledWith([2, 3], expect.objectContaining({
      title: "New reply: Iron farm", url: "/forums/discussion/4#post-9",
    }));
  });

  it("does not notify someone twice while the first is unread", async () => {
    notifications.refreshUnreadForumNotifications.mockResolvedValue(new Set([2]));
    await notifyReply({ postId: 9 });
    expect(notifiedUsers()).toEqual([3]);
  });

  it("only tells people who can still see a restricted category", async () => {
    forum.getReplyForNotification.mockResolvedValue({ ...reply, viewPermission: "zander.forums.staff" });
    getUserPermissions.mockImplementation(async ({ userId }) => {
      if (userId === 2) return ["zander.forums.staff"];
      throw new Error("LuckPerms is down");
    });
    await notifyReply({ postId: 9 });
    expect(notifiedUsers()).toEqual([2]);
  });

  it.each([["an opening post", { isOriginal: 1 }], ["an unpublished discussion", { status: "draft" }]])("ignores %s", async (_name, change) => {
    forum.getReplyForNotification.mockResolvedValue({ ...reply, ...change });
    await notifyReply({ postId: 9 });
    expect(notifications.createNotificationsForUsers).not.toHaveBeenCalled();
  });

  it("tells someone mentioned once, not also about the reply", async () => {
    forum.getReplyForNotification.mockResolvedValue({ ...reply, content: "<p>@Steve look</p>" });
    forum.getMentionRecipients.mockResolvedValue([{ userId: 2 }]);
    await notifyReply({ postId: 9 });
    expect(forum.getMentionRecipients).toHaveBeenCalledWith(["steve"], 4, 1);
    const calls = notifications.createNotificationsForUsers.mock.calls;
    expect(calls.map(([ids, n]) => [ids, n.notificationType])).toEqual([[[2], "forum_mention"], [[3], "forum_reply"]]);
  });

  it("tells people mentioned in a new discussion", async () => {
    forum.getReplyForNotification.mockResolvedValue({ ...reply, isOriginal: 1, content: "<p>@Steve</p>" });
    forum.getMentionRecipients.mockResolvedValue([{ userId: 2 }]);
    await notifyMentions({ discussionId: 4 });
    expect(notifiedUsers()).toEqual([2]);
  });

  it("after an edit, only looks up names that were added", async () => {
    forum.getReplyForNotification.mockResolvedValue({ ...reply, content: "<p>@Steve @Alex</p>" });
    await notifyMentions({ postId: 9, previousContent: "<p>@Steve</p>" });
    expect(forum.getMentionRecipients).toHaveBeenCalledWith(["alex"], 4, 1);
    forum.getMentionRecipients.mockClear();
    await notifyMentions({ postId: 9, previousContent: "<p>@steve @alex!</p>" });
    expect(forum.getMentionRecipients).not.toHaveBeenCalled();
  });

  it("does not tell someone about a mention in a category they cannot see", async () => {
    forum.getReplyForNotification.mockResolvedValue({ ...reply, viewPermission: "zander.forums.staff", content: "<p>@Steve</p>" });
    forum.getMentionRecipients.mockResolvedValue([{ userId: 2 }]);
    forum.getReplyRecipients.mockResolvedValue([]);
    await notifyReply({ postId: 9 });
    expect(notifications.createNotificationsForUsers).not.toHaveBeenCalled();
  });
});
