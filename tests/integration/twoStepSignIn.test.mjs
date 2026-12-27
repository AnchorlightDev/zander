import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyFormbody from "@fastify/formbody";
import fastifySession from "@fastify/session";
import bcrypt from "bcrypt";

const state = {};
const PASSWORD = "Correct1horse";
const passwordHash = await bcrypt.hash(PASSWORD, 4);

vi.mock("../../api/common.js", () => ({
  isFeatureWebRouteEnabled: async () => true,
  getGlobalImage: async () => "",
  internalApiHeaders: () => ({}),
  setBannerCookie: (type, message) => state.banners.push(message),
}));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: async () => null }));
vi.mock("../../controllers/auditController.js", () => ({ updateAudit_lastWebsiteLogin: async () => {} }));
vi.mock("../../controllers/emailController.js", () => ({
  sendMail: async (to, subject, template, data) => {
    if (state.mailDown) throw new Error("mail is down");
    state.mail.push({ to, template, code: data.code });
  },
}));
vi.mock("../../controllers/sessionController.js", () => ({
  generateVerificationCode: async () => "123456",
  createEmailVerification: vi.fn(),
  verifyEmailCode: vi.fn(),
  createPasswordResetRequest: vi.fn(),
  verifyPasswordResetCode: vi.fn(),
}));
vi.mock("../../lib/fastifyPrismaSessionStore.js", () => ({ destroySessionsForUser: vi.fn() }));
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class {
    byUsernameOrEmail = async () => state.user;
    byUserId = async () => state.user;
  },
  UserLinkGetter: class {},
  getProfilePicture: async () => "",
  getUserPermissions: async () => state.permissions,
}));
vi.mock("../../controllers/twoFactorController.js", () => ({
  getTwoFactor: async () => (state.hasApp ? { recoveryCodesLeft: 9 } : null),
  createLoginCode: async (userId, code) => { state.loginCode = code; },
  verifyLoginCode: async (userId, code) => code === state.loginCode,
  verifyAppCode: async (userId, code) => code === "654321",
  consumeRecoveryCode: async (userId, code) => code === "ABCD",
}));

const { default: sessionRoutes } = await import("../../routes/sessionRoutes.js");

let nextUserId = 1;
let nextIp = 1; // sign-ins are also limited per IP address

beforeEach(() => {
  Object.assign(state, {
    banners: [], mail: [], mailDown: false, hasApp: false, loginCode: null, permissions: ["meta.staff.1"],
    // A new id each time, because wrong codes are counted per account.
    user: {
      userId: nextUserId++, username: "ModSam", email: "sam@example.com", password_hash: passwordHash,
      email_verified: 1, account_registered: new Date(), account_disabled: 0,
    },
  });
});

/** A browser: keeps its session cookie between requests. */
async function openBrowser({ features = { web: { login: true, register: true } } } = {}) {
  const app = Fastify();
  await app.register(fastifyCookie);
  await app.register(fastifyFormbody);
  await app.register(fastifySession, { cookieName: "sessionId", secret: "x".repeat(40), cookie: { secure: false } });
  app.decorate("view", async (template, data) => `${template} ${data.method}`);
  sessionRoutes(app, null, null, null, { siteConfiguration: { siteName: "Test" } }, null, features, { session: {} });
  app.get("/whoami", async (req) => ({ user: req.session.user ?? null }));

  const remoteAddress = `10.0.0.${nextIp++}`;
  let cookie = "";
  const send = async (method, url, body) => {
    const res = await app.inject({
      method, url, remoteAddress,
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      payload: body && new URLSearchParams(body).toString(),
    });
    const set = [].concat(res.headers["set-cookie"] || []).find((c) => c.startsWith("sessionId="));
    if (set) cookie = set.split(";")[0];
    return res;
  };
  return {
    get: (url) => send("GET", url),
    post: (url, body) => send("POST", url, body),
    logIn: () => send("POST", "/login", { identifier: "ModSam", password: PASSWORD }),
    enterCode: (code) =>
      send("POST", "/login/verify", Object.fromEntries(["first", "second", "third", "fourth", "fifth", "sixth"].map((k, i) => [k, code[i]]))),
    user: async () => (await send("GET", "/whoami")).json().user,
  };
}

describe("two-step sign-in", () => {
  it("lets a player in with a password alone", async () => {
    state.permissions = ["some.perk"];
    const browser = await openBrowser();
    await browser.logIn();
    expect(await browser.user()).toMatchObject({ username: "ModSam", withoutSecondStep: true });
    expect(state.mail).toEqual([]);
  });

  it("asks for a code when it cannot tell whether the account is staff", async () => {
    state.permissions = Object.assign([], { lookupFailed: true });
    const browser = await openBrowser();
    expect((await browser.logIn()).headers.location).toBe("/login/verify");
    expect(await browser.user()).toBeNull();
    expect(state.mail).toHaveLength(1);
  });

  it("asks for a code when signing in to connect Compass or Claude, whatever the rank", async () => {
    state.permissions = ["some.perk"];
    const browser = await openBrowser();
    await browser.get("/login?returnTo=%2Foidc%2Finteraction%2Fabc");
    expect((await browser.logIn()).headers.location).toBe("/login/verify");
    expect(await browser.user()).toBeNull();

    expect((await browser.enterCode("123456")).headers.location).toBe("/oidc/interaction/abc");
    expect((await browser.user()).withoutSecondStep).toBeUndefined();
  });

  it("emails staff a code and does not sign them in before it is entered", async () => {
    const browser = await openBrowser();
    expect((await browser.logIn()).headers.location).toBe("/login/verify");
    expect(await browser.user()).toBeNull();
    expect(state.mail).toEqual([{ to: "sam@example.com", template: "loginCode.ejs", code: "123456" }]);

    await browser.enterCode("000000");
    expect(await browser.user()).toBeNull();

    await browser.enterCode("123456");
    const user = await browser.user();
    expect(user.username).toBe("ModSam");
    expect(user.withoutSecondStep).toBeUndefined();
  });

  it("asks for an app code instead once an app is set up, for anyone", async () => {
    state.hasApp = true;
    state.permissions = [];
    const browser = await openBrowser();
    await browser.logIn();
    expect(state.mail).toEqual([]);
    expect((await browser.get("/login/verify")).body).toBe("session/loginVerify app");
    await browser.enterCode("654321");
    expect((await browser.user()).username).toBe("ModSam");
  });

  it("accepts a recovery code only when an app is set up", async () => {
    state.hasApp = true;
    const withApp = await openBrowser();
    await withApp.logIn();
    await withApp.post("/login/verify", { recoveryCode: "ABCD" });
    expect((await withApp.user()).username).toBe("ModSam");
    expect(state.banners.at(-1)).toContain("9 recovery codes left");

    state.hasApp = false;
    const withEmail = await openBrowser();
    await withEmail.logIn();
    await withEmail.post("/login/verify", { recoveryCode: "ABCD" });
    expect(await withEmail.user()).toBeNull();
  });

  it("limits guesses per account, even across new sign-ins", async () => {
    state.hasApp = true;
    for (let i = 0; i < 8; i++) {
      const browser = await openBrowser();
      await browser.logIn();
      await browser.enterCode("111111");
    }
    const browser = await openBrowser();
    await browser.logIn();
    expect((await browser.enterCode("654321")).headers.location).toBe("/login");
    expect(await browser.user()).toBeNull();
  });

  it("does not let staff in when the code cannot be emailed", async () => {
    state.mailDown = true;
    const browser = await openBrowser();
    expect((await browser.logIn()).headers.location).toBe("/login");
    expect((await browser.get("/login/verify")).headers.location).toBe("/login");
    expect(await browser.user()).toBeNull();
    expect(state.banners.at(-1)).toContain("sign in with Discord");
  });

  it("refuses an account disabled between the two steps", async () => {
    const browser = await openBrowser();
    await browser.logIn();
    state.user.account_disabled = 1;
    await browser.enterCode("123456");
    expect(await browser.user()).toBeNull();
  });

  it("signs out a password-only session that turns out to be staff", async () => {
    state.permissions = [];
    const browser = await openBrowser();
    await browser.logIn();
    process.env.siteAddress ||= "http://localhost";
    await browser.get("/auth/refresh-session");
    expect(await browser.user()).toMatchObject({ withoutSecondStep: true });

    state.permissions = ["zander.web.dashboard"];
    expect((await browser.get("/auth/refresh-session")).headers.location).toBe("/login");
    expect(await browser.user()).toBeNull();
  });

  it("keeps staff signed in on a refresh once they did the second step", async () => {
    const browser = await openBrowser();
    await browser.logIn();
    await browser.enterCode("123456");
    expect((await browser.get("/auth/refresh-session")).headers.location).not.toBe("/login");
    expect((await browser.user()).username).toBe("ModSam");
  });

  it("can be switched off for staff", async () => {
    const browser = await openBrowser({ features: { web: { login: true, staffTwoStep: false } } });
    await browser.logIn();
    expect((await browser.user()).username).toBe("ModSam");
  });
});
