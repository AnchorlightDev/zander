/** getUserPermissions says when LuckPerms could not be read, so sign-in can be careful. */
import { expect, it, vi } from "vitest";

const luckperms = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../../controllers/databaseController.js", () => ({
  default: { query: vi.fn() },
  luckpermsDb: luckperms,
  prisma: {},
}));

const { getUserPermissions } = await import("../../controllers/userController.js");
const user = { userId: 1, uuid: "550e8400-e29b-41d4-a716-446655440000" };

it("reports whether every lookup worked", async () => {
  luckperms.query.mockImplementation((sql, params, done) => done(null, []));
  expect((await getUserPermissions(user)).lookupFailed).toBe(false);

  vi.spyOn(console, "error").mockImplementation(() => {});
  luckperms.query.mockImplementation((sql, params, done) => done(new Error("down")));
  const permissions = await getUserPermissions(user);
  expect([...permissions]).toEqual([]);
  expect(permissions.lookupFailed).toBe(true);
});

it("reports it when only a rank's permissions could not be read", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  luckperms.query.mockImplementation((sql, params, done) =>
    sql.includes("luckperms_group_permissions") ? done(new Error("down")) : done(null, sql.includes("rankSlug") ? [{ rankSlug: "admin" }] : []));
  expect((await getUserPermissions(user)).lookupFailed).toBe(true);
});
