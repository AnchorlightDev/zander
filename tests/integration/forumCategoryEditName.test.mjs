import { describe, it, expect, vi, beforeEach } from "vitest";

const s = vi.hoisted(() => ({ update: null, banner: null }));

vi.mock("../../api/common.js", () => ({
  getGlobalImage: async () => null,
  hasPermission: async () => true,
  setBannerCookie: (...a) => s.banner(...a),
}));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: async () => null }));
vi.mock("../../controllers/forumController.js", () => ({
  getAllCategoriesForAdmin: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: (...a) => s.update(...a),
  deleteCategory: vi.fn(),
  getCategoryById: async (id) => ({ categoryId: id, name: "General", parentCategoryId: null }),
}));
vi.mock("../../controllers/forumBridgeController.js", () => ({
  getBridgeByCategoryId: vi.fn(), getOutboxStats: vi.fn(), listBridges: vi.fn(),
}));
vi.mock("../../services/discordDirectoryService.js", () => ({ getGuildDirectory: vi.fn() }));

const { default: dashboardForumsRoutes } = await import("../../routes/dashboard/forums.js");

const routes = {};
const app = {
  get: (path, handler) => { routes[`GET ${path}`] = handler; },
  post: (path, handler) => { routes[`POST ${path}`] = handler; },
};
dashboardForumsRoutes(app, null, {}, null, { forums: true }, {});

async function edit(body) {
  const res = { redirect: vi.fn(), send: vi.fn() };
  await routes["POST /dashboard/forums/categories/:categoryId/edit"](
    { session: { user: { userId: 1 } }, params: { categoryId: "4" }, body },
    res
  );
  return res;
}

beforeEach(() => {
  s.update = vi.fn(async () => {});
  s.banner = vi.fn();
});

describe("editing a forum category", () => {
  it.each(["", "   ", undefined])("refuses a blank name (%j)", async (name) => {
    const res = await edit({ name, position: "1" });
    expect(s.update).not.toHaveBeenCalled();
    expect(s.banner).toHaveBeenCalledWith("danger", "A category name is required.", res);
    expect(res.redirect).toHaveBeenCalledWith("/dashboard/forums/categories?edit=4");
  });

  it("saves a real name", async () => {
    await edit({ name: " Builds ", position: "1" });
    expect(s.update).toHaveBeenCalledWith(4, expect.objectContaining({ name: "Builds" }));
  });
});
