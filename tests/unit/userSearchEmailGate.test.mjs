import { describe, it, expect, vi } from "vitest";

// Any staff member with the users page could type an email address into the
// search box and learn which account it belongs to, even without the
// permission to see emails. Email is now only matched when asked for.

vi.mock("../../controllers/databaseController.js", () => ({ default: { query: vi.fn() }, prisma: {} }));

const { buildUserFilters } = await import("../../controllers/usersAdminController.js");

describe("user search", () => {
  it("does not match on email by default", () => {
    const { whereSql, params } = buildUserFilters({ search: "someone@example.com" });
    expect(whereSql).not.toMatch(/email LIKE/);
    expect(params).toEqual(["%someone@example.com%", "someone@example.com", "someone@example.com"]);
  });

  it("matches on email for staff allowed to see emails", () => {
    const { whereSql, params } = buildUserFilters({ search: "someone@example.com", searchEmail: true });
    expect(whereSql).toMatch(/email LIKE \?/);
    expect(params).toHaveLength(4);
  });
});
