import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("../../controllers/databaseController.js", () => ({
  default: { query: (sql, params, cb) => cb(null, query(sql, params)) }, prisma: {}, luckpermsDb: {}, punishmentsDb: {}, withPoolTransaction: vi.fn(),
}));

const { searchDiscussions } = await import("../../controllers/forumController.js");

const details = (id) => ({ discussionId: id, title: `T${id}`, slug: `t${id}`, lastPostAt: new Date(), isArchived: 0 });
let titles; let posts;

describe("searchDiscussions", () => {
  beforeEach(() => {
    titles = []; posts = [];
    query.mockReset().mockImplementation((sql, params) => {
      expect(sql.split("?").length - 1).toBe(params.length);
      if (sql.includes("FROM forumPosts p")) return posts;
      if (sql.includes("d.title LIKE")) return titles;
      return params.map(details);
    });
  });

  it("asks the database nothing without visible categories or words", async () => {
    expect(await searchDiscussions({ categoryIds: [], words: ["iron"] })).toEqual({ results: [], total: 0 });
    expect(await searchDiscussions({ categoryIds: [1], words: [] })).toEqual({ results: [], total: 0 });
    expect(query).not.toHaveBeenCalled();
  });

  it("limits both searches to visible, published, unarchived discussions", async () => {
    await searchDiscussions({ categoryIds: [1, 2], words: ["iron", "farm"] });
    expect(query).toHaveBeenCalledTimes(2);
    for (const [sql, params] of query.mock.calls) {
      expect(sql).toContain("d.categoryId IN (?,?)");
      expect(sql).toContain("d.status = 'published'");
      expect(sql).toContain("d.isArchived = 0");
      expect(params.slice(0, 2)).toEqual([1, 2]);
    }
  });

  it("puts title matches first and lists each discussion once", async () => {
    titles = [{ discussionId: 7, title: "Iron" }];
    posts = [
      { postId: 31, discussionId: 5, title: "Help", content: "<p>my iron golem</p>" },
      { postId: 30, discussionId: 7, title: "Iron", content: "<p>iron ore</p>" },
      { postId: 29, discussionId: 5, title: "Help", content: "<p>iron again</p>" },
    ];
    const { results, total } = await searchDiscussions({ categoryIds: [1], words: ["iron"] });
    expect(total).toBe(2);
    expect(results.map(({ discussionId, postId, snippet }) => [discussionId, postId, snippet])).toEqual([
      [7, 30, "iron ore"], [5, 31, "my iron golem"],
    ]);
  });

  it("does not match HTML tags", async () => {
    posts = [{ postId: 1, discussionId: 5, title: "Help", content: "<strong>hello</strong>" }];
    expect((await searchDiscussions({ categoryIds: [1], words: ["strong"] })).total).toBe(0);
  });

  it("pages through results", async () => {
    titles = Array.from({ length: 5 }, (_, i) => ({ discussionId: i + 1, title: "Iron" }));
    const { results, total } = await searchDiscussions({ categoryIds: [1], words: ["iron"], page: 2, perPage: 2 });
    expect(total).toBe(5);
    expect(results.map((r) => r.discussionId)).toEqual([3, 4]);
  });
});
