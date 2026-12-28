import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A permission refresh that missed its deadline is kept for the next request.
// Its result is only as fresh as the moment the fetch STARTED: a rank removed
// after that must still trigger a new refresh, and a result left over from
// long ago must not be applied at all.

const state = vi.hoisted(() => ({ fetches: [], invalidatedAt: 0 }));

vi.mock("../../admin/pageRegistry.js", () => ({ getMenuGroups: () => [] }));
vi.mock("../../controllers/userController.js", () => ({
  getUserPermissions: vi.fn(() => new Promise((resolve, reject) => { state.fetches.push({ resolve, reject }); })),
  UserGetter: class { async byUserId() { return { userId: 7 }; } },
}));
vi.mock("../../controllers/userAccountState.js", () => ({ webLoginBlockReason: () => null }));
vi.mock("../../controllers/rankSyncController.js", () => ({
  isSessionPermissionsInvalidated: (uuid, refreshedAt) =>
    Boolean(state.invalidatedAt) && state.invalidatedAt >= Number(refreshedAt || 0),
}));
vi.mock("../../lib/permissions/staffFlag.mjs", () => ({ hasStaffFlag: (perms) => perms.includes("zander.web.staff") }));
vi.mock("../../lib/twoFactor.mjs", () => ({ staffNeedSecondStep: () => false }));

const noRoutes = vi.hoisted(() => () => ({ default: () => {} }));
vi.mock("../../routes/dashboard/dashboard.js", noRoutes);
vi.mock("../../routes/dashboard/servers.js", noRoutes);
vi.mock("../../routes/dashboard/applications.js", noRoutes);
vi.mock("../../routes/dashboard/announcement.js", noRoutes);
vi.mock("../../routes/dashboard/vault.js", noRoutes);
vi.mock("../../routes/dashboard/ranks.js", noRoutes);
vi.mock("../../routes/dashboard/forums.js", noRoutes);
vi.mock("../../routes/dashboard/support.js", noRoutes);
vi.mock("../../routes/dashboard/scheduler.js", noRoutes);
vi.mock("../../routes/dashboard/webPunishments.js", noRoutes);
vi.mock("../../routes/dashboard/events.js", noRoutes);
vi.mock("../../routes/dashboard/badges.js", noRoutes);
vi.mock("../../routes/dashboard/users.js", noRoutes);
vi.mock("../../routes/dashboard/finance.js", noRoutes);
vi.mock("../../routes/dashboard/webstore.js", noRoutes);
vi.mock("../../routes/dashboard/rankCatalog.js", noRoutes);
vi.mock("../../routes/dashboard/wrapped.js", noRoutes);
vi.mock("../../routes/dashboard/webstoreCategories.js", noRoutes);
vi.mock("../../routes/dashboard/webstoreProducts.js", noRoutes);
vi.mock("../../routes/dashboard/apiClients.js", noRoutes);
vi.mock("../../routes/dashboard/settings.js", noRoutes);
vi.mock("../../routes/dashboard/modules.js", noRoutes);
vi.mock("../../routes/dashboard/forms.js", noRoutes);
vi.mock("../../routes/dashboard/pages.js", noRoutes);
vi.mock("../../routes/dashboard/menus.js", noRoutes);
vi.mock("../../routes/dashboard/resources.js", noRoutes);
vi.mock("../../routes/dashboard/votes.js", noRoutes);
vi.mock("../../routes/dashboard/hero.js", noRoutes);

const { default: dashboardSiteRoutes } = await import("../../routes/dashboard/index.js");

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const STAFF = Object.assign(["zander.web.staff"], { userRanks: ["mod"] });
const PLAYER = Object.assign([], { userRanks: [] });

let hook;
let session;

/** Run one request through the hook, letting its 2.5s deadline pass if the fetch is still out. */
async function request() {
  const pending = hook({ url: "/", session });
  await vi.advanceTimersByTimeAsync(2500);
  await pending;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  state.fetches = [];
  state.invalidatedAt = 0;
  // A fresh hook each test, so no pending refresh carries over.
  dashboardSiteRoutes({ addHook: (name, fn) => { hook = fn; } }, null, null, null, {}, null, {}, {});
  session = { user: { userId: 7, username: "Alex", uuid: "uuid-7", permissions: STAFF, isStaff: true, permissionsRefreshedAt: 0 } };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a permission refresh that finishes late", () => {
  it("does not hide a rank removal made after the fetch started", async () => {
    await request(); // fetch 1 starts, misses the deadline
    expect(state.fetches).toHaveLength(1);

    state.fetches[0].resolve(STAFF); // LuckPerms answers late, with the old rank
    await vi.advanceTimersByTimeAsync(SECOND);
    state.invalidatedAt = Date.now(); // the rank is removed now
    await vi.advanceTimersByTimeAsync(SECOND);

    await request(); // picks up the late result
    const second = hook({ url: "/", session }); // must notice the removal and fetch again
    await vi.advanceTimersByTimeAsync(0);
    expect(state.fetches).toHaveLength(2);
    state.fetches[1].resolve(PLAYER);
    await second;

    expect([...session.user.permissions]).toEqual([]);
    expect(session.user.isStaff).toBe(false);
  });

  it("throws away a late result that is older than the refresh interval", async () => {
    await request(); // fetch 1 starts, misses the deadline
    state.fetches[0].resolve(STAFF);
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE); // the person comes back a day later

    const next = hook({ url: "/", session });
    await vi.advanceTimersByTimeAsync(0);
    expect(state.fetches).toHaveLength(2); // the day-old answer was not used
    state.fetches[1].resolve(PLAYER);
    await next;

    expect([...session.user.permissions]).toEqual([]);
  });

  it("still uses a late result that is recent", async () => {
    session.user.permissions = PLAYER;
    session.user.isStaff = false;
    await request();
    state.fetches[0].resolve(STAFF);
    await vi.advanceTimersByTimeAsync(SECOND);

    await request();
    expect(state.fetches).toHaveLength(1);
    expect([...session.user.permissions]).toEqual(["zander.web.staff"]);
    expect(session.user.isStaff).toBe(true);
  });
});
