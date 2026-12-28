import { describe, it, expect, vi, beforeEach } from "vitest";

// /forums/discussion/:id/edit is the edit page, so a thread whose slug is
// "edit" could never be opened through its own link.

const s = vi.hoisted(() => ({ taken: new Set(), inserted: [] }));

vi.mock("../../controllers/databaseController.js", () => {
  const run = async (sql, params = []) => {
    const text = sql.replace(/\s+/g, " ").trim();
    if (/^SELECT discussionId FROM forumDiscussions WHERE categoryId = \? AND slug = \?/.test(text)) {
      return s.taken.has(params[1]) ? [{ discussionId: 1 }] : [];
    }
    if (/^INSERT INTO forumDiscussions/.test(text)) {
      s.inserted.push({ title: params[1], slug: params[2] });
      return { insertId: 55 };
    }
    if (/^INSERT INTO forumPosts/.test(text)) return { insertId: 500 };
    if (/^SELECT/.test(text)) return [{ discussionId: 55, categoryId: 1, title: "x", slug: s.inserted.at(-1)?.slug, status: "published" }];
    return { affectedRows: 1 };
  };
  return {
    default: { query: (sql, params, cb) => run(sql, params).then((rows) => cb(null, rows), (err) => cb(err)) },
    luckpermsDb: { query: (sql, params, cb) => cb(null, []) },
    withPoolTransaction: async (fn) => fn(run),
  };
});
vi.mock("../../api/common.js", () => ({ hashEmail: () => "", isLoggedIn: () => false }));
vi.mock("../../lib/forums/forumEvents.mjs", () => ({
  emitForumEvent: () => {},
  FORUM_EVENTS: new Proxy({}, { get: (_, key) => String(key) }),
  ORIGIN: { WEB: "web", DISCORD: "discord" },
}));

const { createDiscussion } = await import("../../controllers/forumController.js");

const create = (title) => createDiscussion({ categoryId: 1, userId: 2, title, content: "<p>Body</p>" });

beforeEach(() => {
  s.taken = new Set();
  s.inserted = [];
});

describe("discussion slugs", () => {
  it.each(["Edit", "edit!", "EDIT"])("never uses the edit page's path for a thread titled %s", async (title) => {
    await create(title);
    expect(s.inserted).toHaveLength(1);
    expect(s.inserted[0].slug).not.toBe("edit");
    expect(s.inserted[0].slug).toMatch(/^edit-/);
  });

  it("still numbers the slug when the replacement is taken", async () => {
    s.taken.add("edit-discussion");
    await create("Edit");
    expect(s.inserted[0].slug).not.toBe("edit");
    expect(s.inserted[0].slug).not.toBe("edit-discussion");
  });

  it("leaves ordinary titles alone", async () => {
    await create("Edit my base");
    expect(s.inserted[0].slug).toBe("edit-my-base");
  });
});
