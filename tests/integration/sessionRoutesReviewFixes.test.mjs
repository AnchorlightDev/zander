import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyFormbody from "@fastify/formbody";
import fastifySession from "@fastify/session";
import bcrypt from "bcrypt";

/**
 * Three fixes in routes/sessionRoutes.js:
 *  - a sign-up whose email or password was replaced by someone else's
 *    /register must not be completed by the first person's email code
 *  - a reset code that staff sent can be entered without first asking for
 *    another one
 *  - a sign-in while LuckPerms cannot be read must not keep a partial
 *    permission list
 */

const state = vi.hoisted(() => ({}));
const UUID = "0123456789abcdef0123456789abcdef";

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
    state.mail.push({ to, template, code: data.code });
  },
}));
vi.mock("../../controllers/sessionController.js", () => ({
  // A new code each time, so an older email's code stops working.
  generateVerificationCode: async () => String(100000 + state.codesMade++),
  createEmailVerification: async (userId, code) => { state.emailCode = code; },
  verifyEmailCode: async (userId, code) => ({ valid: code === state.emailCode }),
  createPasswordResetRequest: async (userId, code) => { state.resetCode = { userId, code }; },
  verifyPasswordResetCode: async (userId, code) => {
    state.resetChecks.push(userId);
    return { valid: Boolean(state.resetCode) && state.resetCode.userId === userId && state.resetCode.code === code };
  },
}));
vi.mock("../../lib/fastifyPrismaSessionStore.js", () => ({ destroySessionsForUser: async () => {} }));
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class {
    byUsername = async (name) => (state.row && state.row.username === name ? state.row : null);
    byUsernameOrEmail = async (id) => (state.row && [state.row.username, state.row.email].includes(id) ? state.row : null);
    byUserId = async (id) => (state.row && state.row.userId === id ? state.row : null);
    byUUID = async () => state.row;
    byEmail = async (email) => (state.row && state.row.email === email ? state.row : null);
    hasJoined = async () => true;
  },
  UserLinkGetter: class {},
  getProfilePicture: async () => "",
  getUserPermissions: async () => state.permissions,
  createLocalUser: async () => { throw new Error("the row already exists in these tests"); },
  updateLocalUserCredentials: async (userId, { email, passwordHash }) => {
    Object.assign(state.row, { email, password_hash: passwordHash });
  },
  updateUserPassword: async (userId, passwordHash) => { state.row.password_hash = passwordHash; },
  markEmailVerified: async () => { state.row.email_verified = 1; },
  markAccountRegistered: async () => { state.row.account_registered = new Date(); },
}));
vi.mock("../../controllers/twoFactorController.js", () => ({
  getTwoFactor: async () => null,
  createLoginCode: async (userId, code) => { state.loginCode = code; },
  verifyLoginCode: async (userId, code) => code === state.loginCode,
  verifyAppCode: async () => false,
  consumeRecoveryCode: async () => false,
}));

const { default: sessionRoutes } = await import("../../routes/sessionRoutes.js");

const mojang = async () => ({ ok: true, status: 200, json: async () => ({ id: UUID }) });
const SIX = ["first", "second", "third", "fourth", "fifth", "sixth"];
const digits = (code) => Object.fromEntries(SIX.map((k, i) => [k, code[i]]));

let nextIp = 1;
let nextUserId = 1;

async function openBrowser() {
  const app = Fastify();
  await app.register(fastifyCookie);
  await app.register(fastifyFormbody);
  await app.register(fastifySession, { cookieName: "sessionId", secret: "x".repeat(40), cookie: { secure: false } });
  app.decorate("view", async (template, data) => `${template}${data.needsIdentifier ? " needsIdentifier" : ""}`);
  sessionRoutes(app, null, mojang, null, { siteConfiguration: { siteName: "Test" } }, null, { web: { login: true, register: true } }, { session: {} });
  app.get("/whoami", async (req) => ({ user: req.session.user ?? null }));

  const remoteAddress = `10.1.0.${nextIp++}`;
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
    register: (email, password) => send("POST", "/register", { username: "Steve", email, password }),
    user: async () => (await send("GET", "/whoami")).json().user,
  };
}

beforeEach(() => {
  Object.assign(state, {
    banners: [], mail: [], codesMade: 0, emailCode: null, resetCode: null, resetChecks: [], loginCode: null,
    permissions: [],
    // A player who has joined the server and never registered.
    row: { userId: nextUserId++, uuid: UUID, username: "Steve" },
  });
});

describe("a sign-up that someone else overwrote", () => {
  it("finishes the email step for a sign-up nobody touched", async () => {
    const owner = await openBrowser();
    await owner.register("owner@example.com", "Owner1password");
    const res = await owner.post("/register/verify-email", digits(state.emailCode));
    expect(res.headers.location).toBe("/register/minecraft");
    expect(state.row.email_verified).toBe(1);
  });

  it("does not verify another person's email with the owner's code", async () => {
    const owner = await openBrowser();
    await owner.register("owner@example.com", "Owner1password");

    const intruder = await openBrowser();
    await intruder.register("intruder@example.com", "Intruder1password");
    expect(state.row.email).toBe("intruder@example.com");

    // The owner's first code is dead, so they ask for another and enter it.
    await owner.post("/register/verify-email/resend");
    expect(state.mail.at(-1).to).toBe("owner@example.com");
    const res = await owner.post("/register/verify-email", digits(state.mail.at(-1).code));

    expect(state.row.email_verified).toBeUndefined();
    expect(res.headers.location).toBe("/register");
    expect((await owner.get("/register/minecraft")).headers.location).toBe("/register");
  });

  it("does not verify a sign-up whose password was replaced, even with the same email", async () => {
    const owner = await openBrowser();
    await owner.register("owner@example.com", "Owner1password");

    const intruder = await openBrowser();
    await intruder.register("owner@example.com", "Intruder1password");

    await owner.post("/register/verify-email/resend");
    const res = await owner.post("/register/verify-email", digits(state.mail.at(-1).code));

    expect(state.row.email_verified).toBeUndefined();
    expect(res.headers.location).toBe("/register");
  });

  it("lets someone who signs in with the current password finish the email step", async () => {
    const owner = await openBrowser();
    await owner.register("owner@example.com", "Owner1password");

    const later = await openBrowser();
    await later.post("/login", { identifier: "Steve", password: "Owner1password" });
    const res = await later.post("/register/verify-email", digits(state.mail.at(-1).code));
    expect(res.headers.location).toBe("/register/minecraft");
    expect(state.row.email_verified).toBe(1);
  });
});

describe("a password reset code sent by staff", () => {
  const registered = async () => {
    Object.assign(state.row, {
      email: "steve@example.com", password_hash: await bcrypt.hash("Old1password", 4),
      email_verified: 1, account_registered: new Date(), account_disabled: 0,
    });
    // What api/routes/adminUsers.js does: store a code, with no browser session.
    state.resetCode = { userId: state.row.userId, code: "424242" };
  };

  it("shows the code page, asking who the code is for", async () => {
    await registered();
    const browser = await openBrowser();
    const res = await browser.get("/forgot-password/verify");
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("session/forgotPasswordVerify needsIdentifier");
  });

  it("accepts the code with the username and lets them choose a new password", async () => {
    await registered();
    const browser = await openBrowser();
    const res = await browser.post("/forgot-password/verify", { identifier: "Steve", code: "424242" });
    expect(res.headers.location).toBe("/forgot-password/reset");

    await browser.post("/forgot-password/reset", { password: "Brand1newpass", confirmPassword: "Brand1newpass" });
    expect(await bcrypt.compare("Brand1newpass", state.row.password_hash)).toBe(true);
  });

  it("refuses a wrong code and gives no way on to the new password page", async () => {
    await registered();
    const browser = await openBrowser();
    const res = await browser.post("/forgot-password/verify", { identifier: "Steve", code: "000000" });
    expect(res.headers.location).toBe("/forgot-password/verify");
    expect((await browser.get("/forgot-password/reset")).headers.location).toBe("/forgot-password");
  });

  it("answers an unknown name the same way as a wrong code", async () => {
    await registered();
    const known = await openBrowser();
    await known.post("/forgot-password/verify", { identifier: "Steve", code: "000000" });
    const knownBanner = state.banners.at(-1);

    const unknown = await openBrowser();
    const res = await unknown.post("/forgot-password/verify", { identifier: "Nobody", code: "000000" });
    expect(res.headers.location).toBe("/forgot-password/verify");
    expect(state.banners.at(-1)).toBe(knownBanner);
  });

  it("does not check a code for a disabled account", async () => {
    await registered();
    state.row.account_disabled = 1;
    const browser = await openBrowser();
    const res = await browser.post("/forgot-password/verify", { identifier: "Steve", code: "424242" });
    expect(res.headers.location).toBe("/forgot-password/verify");
    expect(state.resetChecks).toEqual([]);
  });

  it("still sends a visitor with no name and no reset under way back to the start", async () => {
    const browser = await openBrowser();
    const res = await browser.post("/forgot-password/verify", { code: "424242" });
    expect(res.headers.location).toBe("/forgot-password");
  });
});

describe("signing in while LuckPerms cannot be read", () => {
  it("keeps none of a partial permission list and marks it to be read again", async () => {
    Object.assign(state.row, {
      email: "steve@example.com", password_hash: await bcrypt.hash("Old1password", 4),
      email_verified: 1, account_registered: new Date(), account_disabled: 0,
    });
    // The group nodes loaded, the player's own denials did not.
    state.permissions = Object.assign(["zander.web.dashboard", "zander.web.users"], { userRanks: ["mod"], lookupFailed: true });

    const browser = await openBrowser();
    await browser.post("/login", { identifier: "Steve", password: "Old1password" });
    await browser.post("/login/verify", digits(state.loginCode));

    const user = await browser.user();
    expect(user.username).toBe("Steve");
    expect(user.permissions).toEqual([]);
    expect(user.ranks).toEqual([]);
    expect(user.permissionsRefreshedAt).toBe(0);
  });

  it("stores the permissions as usual when they were read in full", async () => {
    Object.assign(state.row, {
      email: "steve@example.com", password_hash: await bcrypt.hash("Old1password", 4),
      email_verified: 1, account_registered: new Date(), account_disabled: 0,
    });
    state.permissions = Object.assign(["some.perk"], { userRanks: ["member"], lookupFailed: false });

    const browser = await openBrowser();
    await browser.post("/login", { identifier: "Steve", password: "Old1password" });

    const user = await browser.user();
    expect(user.permissions).toEqual(["some.perk"]);
    expect(user.ranks).toEqual([{ rankSlug: "member" }]);
    expect(user.permissionsRefreshedAt).toBeGreaterThan(0);
  });
});
