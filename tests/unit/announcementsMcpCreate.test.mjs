import { describe, it, expect, vi } from "vitest";

vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));

const createPost = vi.fn(async () => 64);
const getPost = vi.fn(async (id) => ({ postId: id, title: null, status: "scheduled", platforms: [] }));
vi.mock("../../services/announcementPostService.js", () => ({
  createPost: (...a) => createPost(...a),
  updatePost: vi.fn(),
  deletePost: vi.fn(),
  getPost: (...a) => getPost(...a),
  listPosts: vi.fn(),
}));

const { announcementTools } = await import("../../lib/mcp/tools/announcements.mjs");
const create = announcementTools.find((t) => t.name === "announcements_create");
const ctx = { user: { userId: 1 } };

describe("announcements_create shared date defaults", () => {
  it("cascades top-level startDate/endDate onto a multi-platform post", async () => {
    createPost.mockClear();
    await create.handler(
      {
        platforms: [
          { platform: "web", body: "Gift a rank" },
          { platform: "tip", colourMessageFormat: "&aGift a rank" },
        ],
        startDate: "2026-12-18T10:00:00+11:00",
        endDate: "2026-12-25T10:00:00+11:00",
      },
      ctx
    );

    expect(createPost).toHaveBeenCalledTimes(1);
    const arg = createPost.mock.calls[0][0];
    // The post-level dates must reach createPost via `shared` so resolveRow can
    // cascade them onto the platform rows (regression: they were dropped before).
    expect(arg.shared.startDate).toBe("2026-12-17T23:00:00.000Z");
    expect(arg.shared.endDate).toBe("2026-12-24T23:00:00.000Z");
    // The platform rows themselves set no dates, so they inherit the shared ones.
    expect(arg.platforms.every((p) => p.startDate === undefined)).toBe(true);
    expect(arg.platforms.every((p) => p.endDate === undefined)).toBe(true);
  });

  it("lets a platform keep its own date over the shared default", async () => {
    createPost.mockClear();
    await create.handler(
      {
        platforms: [{ platform: "web", body: "x", startDate: "2026-12-20T10:00:00+11:00" }],
        startDate: "2026-12-18T10:00:00+11:00",
      },
      ctx
    );

    const arg = createPost.mock.calls[0][0];
    expect(arg.shared.startDate).toBe("2026-12-17T23:00:00.000Z");
    expect(arg.platforms[0].startDate).toBe("2026-12-19T23:00:00.000Z");
  });

  it("omits shared dates entirely when none are given", async () => {
    createPost.mockClear();
    await create.handler(
      { platforms: [{ platform: "web", body: "x" }] },
      ctx
    );

    const arg = createPost.mock.calls[0][0];
    expect(arg.shared.startDate).toBeUndefined();
    expect(arg.shared.endDate).toBeUndefined();
  });
});
