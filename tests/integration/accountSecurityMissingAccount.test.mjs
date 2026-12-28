import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyFormbody from "@fastify/formbody";
import fastifySession from "@fastify/session";

/**
 * /account/security with a session whose users row is gone (deleted or merged
 * into another account). Every handler returned without answering, so the
 * request hung until the browser or the proxy gave up.
 */

const state = vi.hoisted(() => ({ account: null }));

vi.mock("../../api/common.js", () => ({
  isFeatureWebRouteEnabled: async () => true,
  getGlobalImage: async () => "",
  generateLog: async () => {},
  setBannerCookie: () => {},
}));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: async () => null }));
vi.mock("../../controllers/twoFactorController.js", () => ({
  getTwoFactor: async () => null,
  consumeRecoveryCode: async () => false,
  disableTwoFactor: async () => {},
  enableTwoFactor: async () => [],
  replaceRecoveryCodes: async () => [],
  verifyAppCode: async () => false,
}));
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class {
    byUserId = async () => state.account;
  },
}));

const { default: accountSecurityRoutes } = await import("../../routes/accountSecurityRoutes.js");

async function openBrowser() {
  const app = Fastify();
  await app.register(fastifyCookie);
  await app.register(fastifyFormbody);
  await app.register(fastifySession, { cookieName: "sessionId", secret: "x".repeat(40), cookie: { secure: false } });
  app.decorate("view", async (template) => template);
  accountSecurityRoutes(app, { siteConfiguration: { siteName: "Test" } }, { web: { login: true } });
  app.post("/seed", async (req) => {
    req.session.user = { userId: 5, username: "GoneSam" };
    return {};
  });
  app.get("/whoami", async (req) => ({ user: req.session.user ?? null }));

  let cookie = "";
  const send = async (method, url, body) => {
    const res = await app.inject({
      method, url,
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      payload: body && new URLSearchParams(body).toString(),
    });
    const set = [].concat(res.headers["set-cookie"] || []).find((c) => c.startsWith("sessionId="));
    if (set) cookie = set.split(";")[0];
    return res;
  };
  await send("POST", "/seed", {});
  return {
    get: (url) => send("GET", url),
    post: (url, body) => send("POST", url, body || {}),
    user: async () => (await send("GET", "/whoami")).json().user,
  };
}

/** The response, or "no answer" when the handler never sends one. */
const answerOf = (request) =>
  Promise.race([request, new Promise((resolve) => setTimeout(() => resolve("no answer"), 1500))]);

beforeEach(() => {
  state.account = null;
});

describe("/account/security when the signed-in account no longer exists", () => {
  it("sends the visitor to sign in again and ends the session", async () => {
    const browser = await openBrowser();
    const res = await answerOf(browser.get("/account/security"));
    expect(res).not.toBe("no answer");
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/login");
    expect(await browser.user()).toBeNull();
  });

  it.each(["start", "confirm", "recovery-codes", "disable"])("answers a %s request as well", async (action) => {
    const browser = await openBrowser();
    const res = await answerOf(browser.post(`/account/security/${action}`, { password: "x", code: "123456" }));
    expect(res).not.toBe("no answer");
    expect(res.headers.location).toBe("/login");
  });

  it("still shows the page to an account that exists", async () => {
    state.account = { userId: 5, username: "GoneSam", password_hash: "hash" };
    const browser = await openBrowser();
    const res = await browser.get("/account/security");
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("session/accountSecurity");
  });
});
