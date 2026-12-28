import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Staff whose rank holds a wildcard (zander.web.* or *) must get the same
// staff tabs on a profile as staff holding the exact node.

const state = vi.hoisted(() => ({ punishmentLookups: 0 }));

vi.mock("../../services/userTicketService.js", () => ({
  canViewUserTickets: () => false,
  getStaffUserTickets: vi.fn(async () => []),
}));
vi.mock("../../api/common.js", () => ({
  getGlobalImage: vi.fn(async () => null),
  isLoggedIn: vi.fn(() => true),
  setBannerCookie: vi.fn(),
}));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: vi.fn(async () => null) }));
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class {
    async hasJoined() { return true; }
    async byUsername() { return { userId: 1 }; }
  },
  getProfilePicture: vi.fn(async () => null),
  getUserLastSession: vi.fn(async () => null),
  getUserPermissions: vi.fn(async () => []),
  getUserStats: vi.fn(async () => null),
  linkDiscordAccount: vi.fn(),
  mergePlaceholderUser: vi.fn(),
  resolveDiscordLinkConflict: vi.fn(),
  unlinkDiscordAccount: vi.fn(),
}));
vi.mock("../../controllers/supportTicketController.js", () => ({
  getTicketsAccessibleByUser: vi.fn(async () => []),
  getOpenTicketsWithChannelForUser: vi.fn(async () => []),
}));
vi.mock("../../services/profileService.js", () => ({
  getUserByUsername: vi.fn(async () => ({ userId: 50, username: "Target", discordId: null })),
  getUserRanks: vi.fn(async () => []),
  getReportsByReporterId: vi.fn(async () => ({ success: true, data: [] })),
  getUserPunishments: vi.fn(async () => {
    state.punishmentLookups += 1;
    return { success: true, data: [{ id: 1, type: "ban" }] };
  }),
}));
vi.mock("../../controllers/badgeController.js", () => ({ getBadgesForUser: vi.fn(async () => []) }));
vi.mock("../../controllers/heroController.js", () => ({ imageLibrary: vi.fn(() => []) }));
vi.mock("../../controllers/webstoreController.js", () => ({ retryDeferredDiscordRoles: vi.fn() }));
vi.mock("../../controllers/discordPunishmentController.js", () => ({
  getDiscordPunishmentsForProfile: vi.fn(async () => []),
  hasActiveWebBan: vi.fn(async () => false),
}));
vi.mock("../../controllers/watchController.js", () => ({
  getPlatformConnectionsByUserId: vi.fn(async () => []),
  upsertPlatformConnection: vi.fn(),
  deactivatePlatformConnection: vi.fn(),
}));
vi.mock("../../lib/discord/nicknameCheck.mjs", () => ({ checkAndReportNickname: vi.fn() }));
vi.mock("../../lib/discord/rankRoleSync.mjs", () => ({ syncMemberRankRoles: vi.fn(), stripAllTrackedRankRoles: vi.fn() }));
vi.mock("../../lib/discord/linkedRoleSync.mjs", () => ({ syncLinkedRoleForDiscordId: vi.fn() }));
vi.mock("../../controllers/boosterRewardController.js", () => ({ syncBoosterRewardsForDiscordId: vi.fn() }));

const { default: profileSiteRoutes } = await import("../../routes/profileRoutes.js");

const routes = {};
let viewData;
const register = (path, handler) => { routes[path] = handler; };
const app = {
  get: register,
  post: register,
  view: async (name, data) => { viewData = data; return "<html></html>"; },
};
profileSiteRoutes(app, null, null, () => null, {}, null, {}, {});

async function viewProfileAs(permissions) {
  viewData = null;
  const req = {
    params: { username: "Target" },
    query: {},
    session: permissions ? { user: { userId: 9, username: "Viewer", permissions, ranks: [] } } : {},
  };
  const res = { header() { return this; }, status() { return this; }, send() { return this; }, view() { return this; } };
  await routes["/profile/:username"](req, res);
  return viewData;
}

beforeEach(() => {
  state.punishmentLookups = 0;
});

describe("staff tabs on a player's profile", () => {
  it.each([["*"], ["zander.web.*"], ["zander.*"]])("%s opens the punishments, audit and reports tabs", async (wildcard) => {
    const data = await viewProfileAs([wildcard]);
    expect(data.canSeePunishments).toBe(true);
    expect(data.canSeeAudit).toBe(true);
    expect(data.canSeeReports).toBe(true);
    expect(data.profilePunishmentsApiData.data).toHaveLength(1);
  });

  it("an exact node opens only its own tab", async () => {
    const data = await viewProfileAs(["zander.web.audit"]);
    expect(data.canSeePunishments).toBe(false);
    expect(data.canSeeAudit).toBe(true);
    expect(data.canSeeReports).toBe(false);
    expect(state.punishmentLookups).toBe(0);
  });

  it("a player with no staff nodes, and a guest, get none of them", async () => {
    for (const permissions of [["zander.web.tickets"], null]) {
      const data = await viewProfileAs(permissions);
      expect(data.canSeePunishments).toBe(false);
      expect(data.canSeeAudit).toBe(false);
      expect(data.canSeeReports).toBe(false);
    }
    expect(state.punishmentLookups).toBe(0);
  });

  it("the page uses those answers instead of matching node names itself", () => {
    const template = readFileSync(new URL("../../views/modules/profile/profile.ejs", import.meta.url), "utf8");
    expect(template).not.toMatch(/contextPermissions\.includes\(/);
    for (const flag of ["canSeePunishments", "canSeeAudit", "canSeeReports"]) {
      expect(template).toContain(flag);
    }
  });
});
