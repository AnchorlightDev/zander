import { beforeEach, describe, expect, it, vi } from "vitest";

// Retracting a "now live" tip must remove only that tip's own parent post.
// A tiny in-memory stand-in for the two tables answers the statements the
// controller sends, including the old unscoped clean-up, so the test shows
// what the database would be left with.

const tables = vi.hoisted(() => ({ posts: [], announcements: [] }));

const query = vi.hoisted(() => vi.fn());

vi.mock("../../controllers/databaseController.js", () => ({
  default: { query },
  luckpermsDb: { query: vi.fn() },
}));

vi.mock("../../controllers/userController.js", () => ({ getUserPermissions: vi.fn() }));
vi.mock("../../controllers/announcementController.js", () => ({ createAnnouncementPost: vi.fn() }));

function run(sql, params) {
  const text = sql.replace(/\s+/g, " ").trim();
  if (/^SELECT postId FROM announcements WHERE announcementId ?= ?\?/i.test(text)) {
    return tables.announcements.filter((a) => a.announcementId === params[0]).map((a) => ({ postId: a.postId }));
  }
  if (/^DELETE FROM announcements WHERE announcementId ?= ?\?/i.test(text)) {
    tables.announcements = tables.announcements.filter((a) => a.announcementId !== params[0]);
    return { affectedRows: 1 };
  }
  if (/^DELETE p FROM announcement_posts p LEFT JOIN announcements a/i.test(text)) {
    // The unscoped form: every post with no announcement rows.
    tables.posts = tables.posts.filter((p) => tables.announcements.some((a) => a.postId === p.postId));
    return { affectedRows: 1 };
  }
  if (/^DELETE FROM announcement_posts WHERE postId ?= ?\? AND NOT EXISTS/i.test(text)) {
    const postId = params[0];
    if (!tables.announcements.some((a) => a.postId === postId)) {
      tables.posts = tables.posts.filter((p) => p.postId !== postId);
    }
    return { affectedRows: 1 };
  }
  throw new Error(`Unexpected SQL in test: ${text}`);
}

const { deleteAnnouncementById } = await import("../../controllers/watchController.js");

describe("deleteAnnouncementById", () => {
  beforeEach(() => {
    query.mockReset();
    query.mockImplementation((sql, params, cb) => {
      const done = typeof params === "function" ? params : cb;
      const args = typeof params === "function" ? [] : params;
      try {
        done(null, run(sql, args));
      } catch (error) {
        done(error);
      }
    });
    tables.posts = [{ postId: 10 }, { postId: 11 }, { postId: 12 }];
    tables.announcements = [
      { announcementId: 100, postId: 10 }, // the tip being retracted
      { announcementId: 101, postId: 12 }, // an unrelated announcement
    ];
    // postId 11 has no rows yet: another tip's post, created a moment ago,
    // whose announcement row has not been inserted yet.
  });

  it("removes the tip and its own post", async () => {
    await deleteAnnouncementById(100);
    expect(tables.announcements.map((a) => a.announcementId)).toEqual([101]);
    expect(tables.posts.map((p) => p.postId)).not.toContain(10);
  });

  it("leaves other posts alone, including one that has no rows yet", async () => {
    await deleteAnnouncementById(100);
    expect(tables.posts.map((p) => p.postId)).toEqual([11, 12]);
  });

  it("keeps the post when it still has another announcement", async () => {
    tables.announcements.push({ announcementId: 102, postId: 10 });
    await deleteAnnouncementById(100);
    expect(tables.posts.map((p) => p.postId)).toEqual([10, 11, 12]);
  });

  it("does nothing to posts when the announcement does not exist", async () => {
    await deleteAnnouncementById(999);
    expect(tables.posts.map((p) => p.postId)).toEqual([10, 11, 12]);
  });
});
