import { describe, it, expect, vi } from "vitest";

// An idempotency key belongs to the person and tool that sent it: another
// user, or another tool, sending the same key must not get the stored result.
vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));

let nextPostId = 100;
const createPost = vi.fn(async () => nextPostId++);
vi.mock("../../services/announcementPostService.js", () => ({
  createPost: (...a) => createPost(...a),
  updatePost: vi.fn(),
  deletePost: vi.fn(),
  getPost: async (id) => ({ postId: id, title: `Post ${id}`, status: "scheduled", platforms: [] }),
  listPosts: vi.fn(),
}));

const { checkIdempotency, storeIdempotency, idempotencyScope } = await import("../../lib/mcp/tools/helpers.mjs");
const { announcementTools } = await import("../../lib/mcp/tools/announcements.mjs");
const create = announcementTools.find((t) => t.name === "announcements_create");

describe("MCP idempotency scope", () => {
  it("does not return one user's stored result to another user", () => {
    const a = idempotencyScope({ user: { userId: 1 } }, "events_create");
    const b = idempotencyScope({ user: { userId: 2 } }, "events_create");
    storeIdempotency("scope-key-1", { secret: "A's draft" }, a);
    expect(checkIdempotency("scope-key-1", b)).toBeNull();
    expect(checkIdempotency("scope-key-1", a)).toEqual({ secret: "A's draft" });
  });

  it("does not return one tool's stored result to another tool", () => {
    const user = { user: { userId: 1 } };
    storeIdempotency("scope-key-2", { tool: "events" }, idempotencyScope(user, "events_create"));
    expect(checkIdempotency("scope-key-2", idempotencyScope(user, "announcements_create"))).toBeNull();
  });

  it("announcements_create creates a second post when another user reuses the key", async () => {
    const args = { announcementType: "web", body: "Hello", idempotencyKey: "scope-key-3" };
    const first = await create.handler({ ...args }, { user: { userId: 1 } });
    const second = await create.handler({ ...args }, { user: { userId: 2 } });
    const repeat = await create.handler({ ...args }, { user: { userId: 1 } });

    expect(createPost).toHaveBeenCalledTimes(2);
    expect(second.post).not.toEqual(first.post);
    expect(repeat).toEqual(first);
  });
});
