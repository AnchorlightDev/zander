import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import Fastify from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifySession from "@fastify/session";

/**
 * A demoted or disabled account must lose its access on the JSON API and the
 * /redirect form handlers too, not only on site pages. Those routes sit
 * outside the dashboard's own refresh hook, so a session that only ever called
 * /api/events/* kept the permissions it had at sign-in.
 */

const state = vi.hoisted(() => ({ account: null, permissions: [], lookups: 0 }));

vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class {
    byUserId = async () => state.account;
  },
  getUserPermissions: async () => {
    state.lookups++;
    return state.permissions;
  },
}));
vi.mock("../../controllers/rankSyncController.js", () => ({
  isSessionPermissionsInvalidated: () => false,
}));
vi.mock("../../controllers/apiClientController.js", () => ({
  getClientByPrefixCached: vi.fn(),
  touchLastUsed: vi.fn(),
}));

const { sessionPermissionHook, resetSessionPermissionRefresh } = await import("../../lib/sessionPermissionRefresh.mjs");
const { default: verifyToken } = await import("../../api/routes/verifyToken.js");

const TEN_MINUTES = 10 * 60_000;
const EDITOR = ["zander.web.events.edit"];

/** Laid out like app.js: the API and /redirect plugins come before the session plugin. */
async function openBrowser() {
  const app = Fastify();
  await app.register((instance, options, next) => {
    instance.addHook("preValidation", sessionPermissionHook);
    instance.addHook("preValidation", verifyToken);
    instance.post("/api/events/create", async () => ({ success: true }));
    next();
  });
  await app.register((instance, options, next) => {
    instance.post("/redirect/web/user/profile/about", async (req) => ({ user: req.session.user?.username ?? null }));
    next();
  });
  await app.register(fastifyCookie);
  await app.register(fastifySession, { cookieName: "sessionId", secret: "x".repeat(40), cookie: { secure: false } });
  app.addHook("preHandler", sessionPermissionHook);
  app.post("/seed", async (req) => {
    req.session.user = req.body;
    return {};
  });
  app.get("/whoami", async (req) => ({ user: req.session.user ?? null }));

  let cookie = "";
  const send = async (method, url, body) => {
    const res = await app.inject({
      method, url,
      headers: { cookie, "sec-fetch-site": "same-origin", ...(body ? { "content-type": "application/json" } : {}) },
      payload: body && JSON.stringify(body),
    });
    const set = [].concat(res.headers["set-cookie"] || []).find((c) => c.startsWith("sessionId="));
    if (set) cookie = set.split(";")[0];
    return res;
  };
  return {
    signIn: (user) => send("POST", "/seed", user),
    post: (url) => send("POST", url, {}),
    user: async () => (await send("GET", "/whoami")).json().user,
  };
}

let nextUserId = 1;
const sessionUser = (overrides = {}) => ({
  userId: nextUserId++, username: "EventSam", uuid: "u-1",
  permissions: EDITOR, permissionsRefreshedAt: Date.now() - TEN_MINUTES, ...overrides,
});

beforeEach(() => {
  resetSessionPermissionRefresh();
  Object.assign(state, { account: { userId: 1, account_disabled: 0 }, permissions: EDITOR, lookups: 0 });
});

describe("session permissions on routes outside the site pages", () => {
  it("still lets an editor create an event", async () => {
    const browser = await openBrowser();
    await browser.signIn(sessionUser());
    expect((await browser.post("/api/events/create")).statusCode).toBe(200);
    expect((await browser.user()).permissionsRefreshedAt).toBeGreaterThan(Date.now() - 60_000);
  });

  it("refuses the events API once the rank was taken away", async () => {
    const browser = await openBrowser();
    await browser.signIn(sessionUser());
    state.permissions = [];
    expect((await browser.post("/api/events/create")).statusCode).toBe(403);
    expect((await browser.user()).permissions).toEqual([]);
  });

  it("refuses the events API for a disabled account and ends its session", async () => {
    const browser = await openBrowser();
    await browser.signIn(sessionUser());
    state.account = { userId: 1, account_disabled: 1 };
    expect((await browser.post("/api/events/create")).statusCode).toBe(401);
    expect(await browser.user()).toBeNull();
  });

  it("ends a disabled account's session on the /redirect form handlers", async () => {
    const browser = await openBrowser();
    await browser.signIn(sessionUser());
    state.account = { userId: 1, account_disabled: 1 };
    expect((await browser.post("/redirect/web/user/profile/about")).json()).toEqual({ user: null });
  });

  it("does not look anything up while the permissions are recent", async () => {
    const browser = await openBrowser();
    await browser.signIn(sessionUser({ permissionsRefreshedAt: Date.now() }));
    state.permissions = [];
    expect((await browser.post("/api/events/create")).statusCode).toBe(200);
    expect(state.lookups).toBe(0);
  });

  it("keeps the current permissions when LuckPerms could not be read", async () => {
    const browser = await openBrowser();
    await browser.signIn(sessionUser());
    state.permissions = Object.assign([], { lookupFailed: true });
    expect((await browser.post("/api/events/create")).statusCode).toBe(200);
    expect((await browser.user()).permissions).toEqual(EDITOR);
    // And it waits before asking again, so an outage does not slow every request.
    await browser.post("/api/events/create");
    expect(state.lookups).toBe(1);
  });

  it("leaves the user an MCP tool call acts as alone", async () => {
    const user = sessionUser();
    state.permissions = [];
    const req = { session: { user } }; // lib/mcp/principal.mjs swaps in a plain object
    await sessionPermissionHook(req);
    expect(req.session.user.permissions).toEqual(EDITOR);
  });

  it("is registered in app.js for the API and for every other route", () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "app.js"), "utf8");
    const apiHook = source.indexOf('instance.addHook("preValidation", sessionPermissionHook)');
    expect(apiHook).toBeGreaterThan(-1);
    expect(apiHook).toBeLessThan(source.indexOf('instance.addHook("preValidation", verifyToken)'));
    expect(source).toContain('app.addHook("preHandler", sessionPermissionHook)');
  });
});
