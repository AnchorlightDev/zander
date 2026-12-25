import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("../../controllers/databaseController.js", () => ({
  default: { query: (sql, params, cb) => (typeof params === "function" ? params(null, []) : cb(null, query(sql, params))) },
}));

const { refreshUnreadForumNotifications, markForumNotificationsRead } = await import("../../controllers/notificationController.js");

describe("stored forum notifications", () => {
  beforeEach(() => {
    query.mockReset().mockImplementation((sql, params) => {
      expect(sql.split("?").length - 1).toBe(params.length);
      return sql.startsWith("SELECT") ? [{ userId: 2 }] : { affectedRows: 1 };
    });
  });

  it("refreshes only the unread ones for that discussion, and says whose", async () => {
    expect(await refreshUnreadForumNotifications([2, 3], 4, "Alex replied")).toEqual(new Set([2]));
    const [sql, params] = query.mock.calls[1];
    expect(sql).toContain("isRead = 0");
    expect(params).toEqual(["Alex replied", "forum_reply", "/forums/discussion/4#post-%", 2, 3]);
  });

  it("does nothing without recipients", async () => {
    expect(await refreshUnreadForumNotifications([], 4, "x")).toEqual(new Set());
    expect(query).not.toHaveBeenCalled();
  });

  it("marks one person's notifications for a discussion as read", async () => {
    expect(await markForumNotificationsRead(2, 4)).toBe(true);
    expect(query.mock.calls[0][1]).toEqual([2, "forum_reply", "forum_mention", "/forums/discussion/4#post-%"]);
  });
});
