import { beforeEach, describe, expect, it, vi } from "vitest";

const forum = { getReplyForNotification: vi.fn(), getReplyRecipients: vi.fn() };
const notifications = { createNotificationsForUsers: vi.fn(), refreshUnreadForumNotifications: vi.fn() };
const getUserPermissions = vi.fn();

vi.mock("../../controllers/forumController.js", () => ({
  getReplyForNotification: (...args) => forum.getReplyForNotification(...args),
  getReplyRecipients: (...args) => forum.getReplyRecipients(...args),
  permissionMatch: (permissions, node) => permissions.includes(node),
}));
vi.mock("../../controllers/notificationController.js", () => ({
  createNotificationsForUsers: (...args) => notifications.createNotificationsForUsers(...args),
  refreshUnreadForumNotifications: (...args) => notifications.refreshUnreadForumNotifications(...args),
}));
vi.mock("../../controllers/userController.js", () => ({ getUserPermissions: (...args) => getUserPermissions(...args) }));

const { notifyReply } = await import("../../lib/forums/forumReplyNotify.mjs");

const reply = { postId: 9, userId: 1, isOriginal: 0, discussionId: 4, title: "Iron farm", status: "published", viewPermission: null, author: "Alex" };
const notifiedUsers = () => notifications.createNotificationsForUsers.mock.calls.flatMap(([ids]) => ids);

describe("forum reply notifications", () => {
  beforeEach(() => {
    forum.getReplyForNotification.mockReset().mockResolvedValue(reply);
    forum.getReplyRecipients.mockReset().mockResolvedValue([{ userId: 2 }, { userId: 3 }]);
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
});
