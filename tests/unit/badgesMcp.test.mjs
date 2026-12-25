import { beforeEach, describe, expect, it, vi } from "vitest";

const badges = {
  getAllBadges: vi.fn(), getBadgeById: vi.fn(), createBadge: vi.fn(), updateBadge: vi.fn(), deleteBadge: vi.fn(),
  getUsersWithBadge: vi.fn(), getBadgesForUser: vi.fn(), assignBadgeToUser: vi.fn(), removeBadgeFromUser: vi.fn(),
};
const generateLog = vi.fn(async () => {});
const luckpermsDb = { query: (sql, [name], done) => done(null, name === "helper" ? [{ name }] : []) };
vi.mock("../../controllers/badgeController.js", () => badges);
vi.mock("../../controllers/databaseController.js", () => ({ default: { query: vi.fn() }, luckpermsDb }));
vi.mock("../../api/common.js", () => ({ generateLog: (...args) => generateLog(...args) }));

const { badgeTools } = await import("../../lib/mcp/tools/badges.mjs");
const { ToolError } = await import("../../lib/mcp/protocol.mjs");
const staff = { user: { userId: 1, permissions: ["zander.web.badges"] } };
const run = (name, args, ctx = staff) => badgeTools.find((tool) => tool.name === name).handler(args, ctx);

const BUILDER = {
  badgeId: 3, name: "Builder", description: "Builds", backgroundColor: "#111111", textColor: "#ffffff", luckpermsGroup: "helper",
};

beforeEach(() => {
  for (const mock of Object.values(badges)) mock.mockReset();
  badges.getAllBadges.mockResolvedValue([BUILDER]);
  badges.getBadgeById.mockImplementation(async (id) => (id === 3 ? BUILDER : null));
  badges.createBadge.mockImplementation(async (data) => ({ badgeId: 4, ...data }));
  badges.updateBadge.mockImplementation(async (badgeId, data) => ({ ...data, badgeId }));
});

describe("badge tools", () => {
  it("creates a badge, filling in the colours", async () => {
    const { badge } = await run("badges_create", { name: " Event Winner ", luckpermsGroup: "Helper" });
    expect(badge).toMatchObject({ badgeId: 4, name: "Event Winner", backgroundColor: "#1a1a2e", textColor: "#ffffff", luckpermsGroup: "helper" });
  });

  it("refuses a name already in use, bad colours and unknown groups", async () => {
    await expect(run("badges_create", { name: "builder" })).rejects.toThrow("already");
    await expect(run("badges_create", { name: " " })).rejects.toThrow(ToolError);
    await expect(run("badges_create", { name: "New", backgroundColor: "red" })).rejects.toThrow("hex");
    await expect(run("badges_update", { badgeId: 3, luckpermsGroup: "helpr" })).rejects.toThrow("No LuckPerms group");
    expect(badges.createBadge).not.toHaveBeenCalled();
    expect(badges.updateBadge).not.toHaveBeenCalled();
  });

  it("changes only what was given, and can clear a field", async () => {
    await run("badges_update", { badgeId: 3, textColor: "#000000", luckpermsGroup: "" });
    expect(badges.updateBadge).toHaveBeenCalledWith(3, { ...BUILDER, textColor: "#000000", luckpermsGroup: "" });
    await expect(run("badges_update", { badgeId: 3 })).rejects.toThrow("Nothing to change");
  });

  it("deletes a badge and says how many people had it", async () => {
    badges.getUsersWithBadge.mockResolvedValue([{ userId: 1 }, { userId: 2 }]);
    expect((await run("badges_delete", { badgeId: 3 })).message).toBe('Deleted the "Builder" badge and took it from 2 people.');
    await expect(run("badges_delete", { badgeId: 9 })).rejects.toThrow("No badge with id 9");
    expect(badges.deleteBadge).toHaveBeenCalledTimes(1);
  });

  it("needs the badges permission", async () => {
    const member = { user: { userId: 2, permissions: [] } };
    for (const [name, args] of [["badges_create", { name: "X" }], ["badges_update", { badgeId: 3, name: "X" }], ["badges_delete", { badgeId: 3 }]]) {
      await expect(run(name, args, member)).rejects.toThrow(ToolError);
    }
    expect(badges.deleteBadge).not.toHaveBeenCalled();
  });
});
