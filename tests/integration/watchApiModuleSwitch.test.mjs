import { beforeEach, describe, expect, it, vi } from "vitest";

// The /api/watch JSON endpoints must go away with the Watch module, the same
// as the /watch page does.

const state = vi.hoisted(() => ({ live: [{ id: 1, title: "Live now" }], videos: [{ id: 2, title: "A video" }] }));

vi.mock("../../api/common.js", () => ({
  getGlobalImage: vi.fn(async () => null),
  isLoggedIn: vi.fn(() => false),
}));
vi.mock("../../controllers/announcementController.js", () => ({
  getWebAnnouncement: vi.fn(async () => null),
}));
vi.mock("../../controllers/watchController.js", () => ({
  getPublicLiveContent: vi.fn(async () => state.live),
  getPublicVideoContent: vi.fn(async () => state.videos),
  getPublicVideoCount: vi.fn(async () => state.videos.length),
}));

const { default: watchSiteRoutes } = await import("../../routes/watchRoutes.js");

function build(features) {
  const routes = {};
  const app = { get: (path, handler) => { routes[path] = handler; } };
  watchSiteRoutes(app, null, null, null, {}, null, features, {});
  return routes;
}

function makeRes() {
  const res = { notFound: false, statusCode: 200, body: undefined };
  res.callNotFound = () => { res.notFound = true; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.send = (body) => { res.body = body; return res; };
  return res;
}

const PATHS = ["/api/watch/live", "/api/watch/videos", "/api/watch"];

describe("watch JSON endpoints and the module switch", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(PATHS)("%s answers not found and sends no content when Watch is off", async (path) => {
    const routes = build({ watch: false });
    const res = makeRes();
    await routes[path]({}, res);
    expect(res.notFound).toBe(true);
    expect(res.body).toBeUndefined();
  });

  it.each(PATHS)("%s still serves content when Watch is on", async (path) => {
    const routes = build({ watch: true });
    const res = makeRes();
    await routes[path]({}, res);
    expect(res.notFound).toBe(false);
    expect(res.body.success).toBe(true);
  });

  it("follows the switch at request time, not at registration", async () => {
    const features = { watch: true };
    const routes = build(features);
    features.watch = false;
    const res = makeRes();
    await routes["/api/watch"]({}, res);
    expect(res.notFound).toBe(true);
  });
});
