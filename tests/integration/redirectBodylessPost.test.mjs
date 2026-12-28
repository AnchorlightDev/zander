import { describe, it, expect, vi, beforeEach } from "vitest";

const post = vi.hoisted(() => vi.fn());
vi.mock("../../api/common.js", () => ({
  hasPermission: async () => true,
  postAPIRequest: (...a) => post(...a),
  setBannerCookie: () => {},
  internalApiHeaders: () => ({}),
}));
vi.mock("../../lib/rateLimiter.mjs", () => ({ checkRateLimit: () => true }));

const modules = {
  announcement: await import("../../api/internal_redirect/announcement.js"),
  application: await import("../../api/internal_redirect/application.js"),
  bridge: await import("../../api/internal_redirect/bridge.js"),
  server: await import("../../api/internal_redirect/server.js"),
  vault: await import("../../api/internal_redirect/vault.js"),
  web: await import("../../api/internal_redirect/web.js"),
};

const routes = {};
for (const mod of Object.values(modules)) {
  mod.default({ get: () => {}, post: (p, h) => { routes[p] = h; } }, {}, {}, {});
}

// These two need a task id, so with no body they answer 400 rather than forward.
const taskRoutes = ["/redirect/bridge/task/reset", "/redirect/bridge/task/report"];

// Every other redirect route that stamps the signed-in user onto the body.
const stampedRoutes = Object.keys(routes).filter(
  (path) =>
    path !== "/redirect/web/user/link" &&
    path !== "/redirect/web/user/profile/banner" &&
    !taskRoutes.includes(path)
);

beforeEach(() => post.mockClear());

describe("redirect routes posted with no body", () => {
  it("covers the routes this test is about", () => {
    expect(stampedRoutes.length).toBeGreaterThanOrEqual(18);
  });

  it.each(stampedRoutes)("%s forwards the signed-in user instead of crashing", async (path) => {
    const req = { session: { user: { userId: 42, username: "Staff" } } };
    const res = { sent: false, redirect: vi.fn(), send: vi.fn(), code() { return this; }, status() { return this; } };
    await routes[path](req, res);
    expect(post).toHaveBeenCalledTimes(1);
    const sent = post.mock.calls[0][1];
    expect(sent.actioningUser ?? sent.userId).toBe(42);
  });

  it.each(taskRoutes)("%s asks for a task id instead of crashing", async (path) => {
    const req = { session: { user: { userId: 42, username: "Staff" } } };
    const res = { sent: false, statusCode: 200, payload: null, code(c) { this.statusCode = c; return this; }, send(p) { this.payload = p; return this; } };
    await routes[path](req, res);
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ success: false, message: "Invalid task id." });
    expect(post).not.toHaveBeenCalled();
  });

  it("/redirect/web/user/profile/banner does not crash either", async () => {
    const req = { session: { user: { userId: 42, username: "Staff" } } };
    const res = { sent: false, redirect: vi.fn() };
    await routes["/redirect/web/user/profile/banner"](req, res);
    expect(post.mock.calls[0][1]).toEqual({ userId: 42, profileBanner_url: undefined });
  });
});
