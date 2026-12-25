import { beforeEach, describe, expect, it, vi } from "vitest";

const setProfileBanner = vi.fn();
const hasActiveWebBan = vi.fn();
const LIBRARY_PHOTO = "/images/globalImages/image.png";

vi.mock("../../controllers/databaseController.js", () => ({ default: {}, prisma: {}, punishmentsDb: {}, luckpermsDb: {} }));
vi.mock("../../controllers/userController.js", async () => {
  const names = [
    "UserGetter", "setProfileDisplayPreferences", "setProfileSocialConnections", "setProfileUserAboutMe",
    "setProfileUserInterests", "setProfileUserPersonal", "getProfilePicture", "getUserStats", "getUserLastSession",
    "getUserPermissions", "getRankPermissions", "UserLinkGetter", "linkUserAccount",
  ];
  return new Proxy(
    { ...Object.fromEntries(names.map((name) => [name, vi.fn()])), setProfileBanner: (...args) => setProfileBanner(...args) },
    { has: () => true }
  );
});
vi.mock("../../controllers/discordPunishmentController.js", () => ({ hasActiveWebBan: (...args) => hasActiveWebBan(...args) }));
vi.mock("../../controllers/heroController.js", () => ({ isLibraryPhoto: (url) => url === LIBRARY_PHOTO }));
vi.mock("../../lib/discord/rankRoleSync.mjs", () => ({ syncMemberRankRoles: vi.fn() }));
vi.mock("../../lib/discord/linkedRoleSync.mjs", () => ({ syncLinkedRoleForDiscordId: vi.fn() }));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: vi.fn() }));

const { default: userRoutes } = await import("../../api/routes/user.js");

const routes = {};
const register = (path, ...args) => { routes[path] = args.at(-1); };
userRoutes({ get: register, post: register, patch: register, delete: register }, {}, {}, {}, {}, {});

async function save(body) {
  let payload;
  const res = { sent: false, status() { return this; }, send(value) { this.sent = true; payload = value; return this; } };
  await routes["/api/user/profile/banner"]({ body, session: {} }, res);
  return payload;
}

describe("choosing a profile banner photo", () => {
  beforeEach(() => {
    setProfileBanner.mockReset().mockResolvedValue(true);
    hasActiveWebBan.mockReset().mockResolvedValue(false);
  });

  it("saves a photo from the library", async () => {
    expect(await save({ userId: 5, profileBanner_url: LIBRARY_PHOTO })).toMatchObject({ success: true });
    expect(setProfileBanner).toHaveBeenCalledWith(5, LIBRARY_PHOTO);
  });

  it("clears the choice when left blank", async () => {
    expect(await save({ userId: 5, profileBanner_url: "" })).toMatchObject({ success: true });
    expect(setProfileBanner).toHaveBeenCalledWith(5, "");
  });

  it("refuses an image from outside the library", async () => {
    expect(await save({ userId: 5, profileBanner_url: "https://evil.test/x.png" })).toMatchObject({ success: false });
    expect(setProfileBanner).not.toHaveBeenCalled();
  });

  it("refuses a banned player", async () => {
    hasActiveWebBan.mockResolvedValue(true);
    expect(await save({ userId: 5, profileBanner_url: LIBRARY_PHOTO })).toMatchObject({ success: false });
    expect(setProfileBanner).not.toHaveBeenCalled();
  });

  it("reports a failed save", async () => {
    setProfileBanner.mockRejectedValue(new Error("db down"));
    expect(await save({ userId: 5, profileBanner_url: LIBRARY_PHOTO })).toMatchObject({ success: false, alertType: "danger" });
  });
});
