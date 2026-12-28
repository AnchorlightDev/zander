import dotenv from "dotenv";
dotenv.config();
import bcrypt from "bcrypt";
import {
  isFeatureWebRouteEnabled,
  setBannerCookie,
  getGlobalImage,
  internalApiHeaders,
} from "../api/common.js";
import { getWebAnnouncement } from "../controllers/announcementController.js";
import {
  UserGetter,
  getProfilePicture,
  getUserPermissions,
  createLocalUser,
  updateLocalUserCredentials,
  updateUserPassword,
  markEmailVerified,
  markAccountRegistered,
  UserLinkGetter,
} from "../controllers/userController.js";
import { updateAudit_lastWebsiteLogin } from "../controllers/auditController.js";
import {
  createEmailVerification,
  generateVerificationCode,
  verifyEmailCode,
  createPasswordResetRequest,
  verifyPasswordResetCode,
} from "../controllers/sessionController.js";
import { sendMail } from "../controllers/emailController.js";
import {
  consumeRecoveryCode,
  createLoginCode,
  getTwoFactor,
  verifyAppCode,
  verifyLoginCode,
} from "../controllers/twoFactorController.js";
import { checkRateLimit, hitBucket } from "../lib/rateLimiter.mjs";
import { secondStepOn, staffMayNeedSecondStep, staffNeedSecondStep } from "../lib/twoFactor.mjs";
import { hasStaffFlag } from "../lib/permissions/staffFlag.mjs";
import { isSafeLocalPath } from "../lib/safeLocalPath.mjs";
import crypto from "crypto";
import { destroySessionsForUser } from "../lib/fastifyPrismaSessionStore.js";
import {
  isPublicPasswordResetEligible,
  maskEmail,
  webLoginBlockReason,
} from "../controllers/userAccountState.js";
// A real cost-12 hash (same cost as registration) of a throwaway string, used
// to equalise login timing for unknown identifiers.
const DUMMY_PASSWORD_HASH = "$2b$12$VOlHTZIGWtehT0xcwCqgg.TjQ9cu1qRRtjQ.4qxLizvzRy0r8WseC";

export default function sessionSiteRoute(
  app,
  client,
  fetch,
  moment,
  config,
  db,
  features,
  lang
) {
  // A POST with no form body (scanners, empty submissions) leaves req.body
  // undefined, and every handler below reads req.body.x directly -- that was a
  // 500 on /login. Treat it as an empty form so each handler's own "fields are
  // required" message answers instead.
  app.addHook("preValidation", async (req) => {
    if (req.method === "POST" && (req.body === undefined || req.body === null)) req.body = {};
  });

  //
  // Session
  //
  const emailVerificationExpiryMinutes = 10;
  const passwordResetExpiryMinutes = 10;
  const secondStepExpiryMinutes = 10;
  const SECOND_STEP_WINDOW_MS = 15 * 60_000;
  const MAX_SECOND_STEP_TRIES = 8;
  const MAX_LOGIN_CODE_EMAILS = 5;
  const passwordRequirements = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d).{8,}$/;

  const buildDiscordAuthorizeUrl = (state) => {
    const params = {
      client_id: process.env.discordClientId,
      redirect_uri: `${process.env.siteAddress}/login/callback`,
      response_type: "code",
      scope: "identify",
      state,
    };

    return `https://discord.com/api/oauth2/authorize?${new URLSearchParams(params)}`;
  };

  const normaliseEmail = (email) => (email || "").trim().toLowerCase();

  const formatMojangUuid = (rawUuid) => {
    if (!rawUuid) return null;

    const cleaned = rawUuid.replace(/-/g, "");
    if (cleaned.length !== 32) {
      return null;
    }

    return `${cleaned.substring(0, 8)}-${cleaned.substring(8, 12)}-${cleaned.substring(
      12,
      16
    )}-${cleaned.substring(16, 20)}-${cleaned.substring(20)}`;
  };

  const logRouteError = (context, error) => {
    const message =
      error && typeof error === "object" && "message" in error
        ? error.message
        : String(error ?? "Unknown error");

    const details = [];
    if (error && typeof error === "object") {
      if ("code" in error && error.code) {
        details.push(`code=${error.code}`);
      }
      if ("status" in error && error.status) {
        details.push(`status=${error.status}`);
      }
      if ("responseCode" in error && error.responseCode) {
        details.push(`responseCode=${error.responseCode}`);
      }
    }

    const suffix = details.length ? ` (${details.join(", ")})` : "";
    console.error(`[SESSION] ${context}: ${message}${suffix}`);
  };

  /**
   * `withoutSecondStep` marks a session opened with a password alone. That is
   * fine for a player, but the permission refresh (routes/dashboard/index.js)
   * ends such a session if the person turns out to be staff.
   */
  async function hydrateUserSession(req, userLoginData, { withoutSecondStep = false } = {}) {
    // Issue a fresh session id at the moment privilege is granted.
    //
    // Without this the id the visitor arrived with survives login, so anyone
    // who managed to fix a known session id on the victim's browser
    // beforehand would hold an authenticated session afterwards. Every login
    // path (local, Discord OAuth, verification link) funnels through here, so
    // regenerating once covers all four callers.
    //
    // returnTo is preserved: it is set before login to remember where the
    // visitor was headed, and dropping it would send them to the dashboard
    // instead of back to the page they wanted.
    try {
      await req.session.regenerate(["returnTo"]);
    } catch (error) {
      logRouteError("session regenerate on login", error);
    }

    const lookedUpPermissions = await getUserPermissions(userLoginData);
    // LuckPerms could not be read in full: the list may be missing the denials
    // that take nodes away, so none of it is kept. permissionsRefreshedAt is
    // left at 0 below so the next request reads it again.
    const lookupFailed = Boolean(lookedUpPermissions?.lookupFailed);
    const userPermissionData = lookupFailed ? Object.assign([], { userRanks: [] }) : lookedUpPermissions;
    // userPermissionData.userRanks is an array of rank slug strings e.g. ["admin","member"]
    const rankSlugs = userPermissionData.userRanks || [];

    // Store ranks as objects so callers can do rank.rankSlug (used across support, appeal, profile routes)
    const userRanks = rankSlugs.map((slug) => ({ rankSlug: slug }));

    // Derive isStaff from whether the user's resolved permissions include meta.staff.1 (set on staff groups in LuckPerms)
    const isStaff = hasStaffFlag(userPermissionData);

    req.session.authenticated = true;
    req.session.user = {
      userId: userLoginData.userId,
      username: userLoginData.username,
      profilePicture: await getProfilePicture(userLoginData.username),
      discordID: userLoginData.discordId,
      // Both spellings are read across the codebase (ticket creation reads
      // discordId); keep them in step until the readers are unified.
      discordId: userLoginData.discordId,
      uuid: userLoginData.uuid,
      ranks: userRanks,
      permissions: userPermissionData,
      permissionsRefreshedAt: lookupFailed ? 0 : Date.now(),
      isStaff,
      ...(withoutSecondStep ? { withoutSecondStep: true } : {}),
    };

    await updateAudit_lastWebsiteLogin(new Date(), userLoginData.username);
  }

  /** Sign in after a password (and second step, when one was needed), then redirect. */
  async function finishPasswordLogin(req, res, user, { rememberMe, withoutSecondStep = false, message }) {
    await hydrateUserSession(req, user, { withoutSecondStep });

    // Extend session to 30 days if "Remember Me" is checked
    if (rememberMe) {
      req.session.cookie.maxAge = 86400000 * 30; // 30 days
    }

    setBannerCookie("success", message || "Logged in successfully.", res);
    const returnTo = isSafeLocalPath(req.session.returnTo) ? req.session.returnTo : null;
    if (returnTo) {
      delete req.session.returnTo;
      return res.redirect(returnTo);
    }
    return res.redirect(`${process.env.siteAddress}/`);
  }

  /** Which second step this account needs after its password: "app", "email" or null. */
  async function secondStepFor(user, req) {
    if (await getTwoFactor(user.userId)) return "app";
    // Connecting Compass or Claude is staff access, and those decide who is
    // staff by their own list of ranks, so it always takes a second step.
    const forStaffApp = String(req.session.returnTo || "").startsWith("/oidc/interaction/");
    if (forStaffApp && secondStepOn(features)) return "email";
    return staffMayNeedSecondStep(await getUserPermissions(user), features) ? "email" : null;
  }

  /** Email a sign-in code. False when too many were sent to this account lately. */
  async function sendLoginCode(user) {
    const sent = hitBucket(`login-code-email:${user.userId}`, SECOND_STEP_WINDOW_MS);
    if (sent.count > MAX_LOGIN_CODE_EMAILS) return false;

    const code = await generateVerificationCode();
    await createLoginCode(user.userId, code, new Date(Date.now() + secondStepExpiryMinutes * 60_000));
    await sendMail(user.email, `Your ${config.siteConfiguration.siteName} sign-in code`, "loginCode.ejs", {
      username: user.username,
      code,
      expiryMinutes: secondStepExpiryMinutes,
      siteAddress: process.env.siteAddress,
      siteName: config.siteConfiguration.siteName,
    });
    return true;
  }

  /** The sign-in waiting for its second step, or null when none or too old. */
  function readPendingLogin(req) {
    const pending = req.session.pendingLogin;
    if (pending && Date.now() <= pending.expiresAt) return pending;
    delete req.session.pendingLogin;
    return null;
  }

  function restartLogin(req, res, message) {
    delete req.session.pendingLogin;
    setBannerCookie("warning", message, res);
    return res.redirect("/login");
  }

  /** The Discord id set by the OAuth callback, or null if missing/tampered. */
  function readSignedDiscordId(req) {
    const raw = req.cookies?.discordId;
    if (!raw) return null;
    const unsigned = req.unsignCookie(raw);
    return unsigned.valid && /^\d{15,22}$/.test(unsigned.value) ? unsigned.value : null;
  }

  /**
   * Whether the sign-up held in this session is still the one on the account.
   * Until the email is verified, anyone may send /register again for the same
   * player and replace the email and password. The first person's code must
   * not then verify the second person's details.
   */
  async function registrationIsCurrent(pendingRegistration) {
    const row = await new UserGetter().byUserId(pendingRegistration.userId);
    if (!row) return false;
    if (normaliseEmail(row.email) !== normaliseEmail(pendingRegistration.email)) return false;
    return !pendingRegistration.passwordHash || row.password_hash === pendingRegistration.passwordHash;
  }

  async function sendRegistrationVerificationCode(userId, username, email) {
    const verificationCode = await generateVerificationCode();
    const expiresAt = new Date(Date.now() + emailVerificationExpiryMinutes * 60000);
    await createEmailVerification(userId, verificationCode, expiresAt);

    await sendMail(
      email,
      `${config.siteConfiguration.siteName} Email Verification`,
      "verificationCode.ejs",
      {
        username,
        code: verificationCode,
        expiryMinutes: emailVerificationExpiryMinutes,
        siteName: config.siteConfiguration.siteName,
      }
    );
  }

  app.get("/login", async function (req, res) {
    if (!checkRateLimit(req, res, { windowMs: 60_000, max: 30 })) return;

    if (req.query.returnTo && typeof req.query.returnTo === "string") {
      const sanitizedReturnTo = isSafeLocalPath(req.query.returnTo) ? req.query.returnTo : null;
      if (sanitizedReturnTo) {
        req.session.returnTo = sanitizedReturnTo;
      }
    }

    if (!req.session.returnTo && req.headers.referer) {
      try {
        const refererUrl = new URL(req.headers.referer);
        const siteAddress = process.env.siteAddress;
        const isSameHost =
          (siteAddress && req.headers.referer.startsWith(siteAddress)) ||
          (req.headers.host && refererUrl.host === req.headers.host);
        if (isSameHost) {
          const refererPath = `${refererUrl.pathname}${refererUrl.search}`;
          if (!refererPath.startsWith("/login") && !refererPath.startsWith("/logout")) {
            req.session.returnTo = refererPath;
          }
        }
      } catch (error) {
        // Ignore invalid referer values.
      }
    }

    if (req.session.user) {
      const returnTo = isSafeLocalPath(req.session.returnTo) ? req.session.returnTo : null;
      if (returnTo) {
        delete req.session.returnTo;
        return res.redirect(returnTo);
      }
      return res.redirect("/dashboard");
    }

    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    // Always start the Discord flow via /login/discord so the OAuth state is
    // generated and stored in the session. Linking straight to Discord's
    // authorize URL from here would skip that step: the callback would find no
    // expected state, reject every sign-in as "expired", and loop back to /login.
    if (req.query.provider === "discord") {
      return res.redirect("/login/discord");
    }

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("session/login", {
      pageTitle: `Login`,
      config: config,
      req: req,
      features: features,
      globalImage: await getGlobalImage(),
      announcementWeb: await getWebAnnouncement(),
      discordAuthorizeUrl: "/login/discord",
    }));
    return;
  });

  app.post("/login", async function (req, res) {
    if (!checkRateLimit(req, res, { windowMs: 15 * 60_000, max: 10 })) return;

    if (req.session.user) {
      return res.redirect("/dashboard");
    }

    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    const identifier = req.body.identifier ? req.body.identifier.trim() : "";
    const password = req.body.password || "";

    if (!identifier || !password) {
      setBannerCookie("warning", "Username/email and password are required.", res);
      return res.redirect(`/login`);
    }

    try {
      const userGetter = new UserGetter();
      const user = await userGetter.byUsernameOrEmail(identifier);

      if (!user || !user.password_hash) {
        // Spend the same bcrypt time as a real check so response timing does
        // not reveal whether the account exists.
        await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
        setBannerCookie("danger", "Invalid credentials.", res);
        return res.redirect(`/login`);
      }

      const passwordMatch = await bcrypt.compare(password, user.password_hash);

      if (!passwordMatch) {
        setBannerCookie("danger", "Invalid credentials.", res);
        return res.redirect(`/login`);
      }

      // Only after the password matched: telling an anonymous caller that an
      // account is disabled would confirm the account exists.
      if (user.account_disabled) {
        setBannerCookie(
          "danger",
          "Your account is disabled. Please contact the team for assistance.",
          res
        );
        return res.redirect(`/login`);
      }

      if (!user.email_verified) {
        req.session.pendingRegistration = {
          userId: user.userId,
          username: user.username,
          email: user.email,
          passwordHash: user.password_hash,
          stage: "EMAIL",
        };
        // The original code may well have expired by now and there was no way
        // to get a new one short of re-registering, so issue a fresh code.
        try {
          await sendRegistrationVerificationCode(user.userId, user.username, user.email);
          setBannerCookie("warning", "Please verify your email to continue. We sent you a new code.", res);
        } catch (mailError) {
          logRouteError("resend verification code on login", mailError);
          setBannerCookie("warning", "Please verify your email to continue.", res);
        }
        return res.redirect(`/register/verify-email`);
      }

      if (!user.account_registered) {
        req.session.pendingRegistration = {
          userId: user.userId,
          username: user.username,
          email: user.email,
          stage: "MINECRAFT",
        };
        setBannerCookie(
          "warning",
          "Please finish verifying your Minecraft account to continue.",
          res
        );
        return res.redirect(`/register/minecraft`);
      }

      const rememberMe = Boolean(req.body.rememberMe);
      const method = await secondStepFor(user, req);
      if (!method) return await finishPasswordLogin(req, res, user, { rememberMe, withoutSecondStep: true });

      if (method === "email") {
        try {
          if (!(await sendLoginCode(user))) {
            return restartLogin(req, res, "Too many sign-in codes were sent. Please wait 15 minutes, or sign in with Discord.");
          }
        } catch (mailError) {
          logRouteError("send login code", mailError);
          return restartLogin(req, res, "We couldn't email your sign-in code. Please try again soon, or sign in with Discord.");
        }
      }
      req.session.pendingLogin = {
        userId: user.userId,
        method,
        rememberMe,
        email: method === "email" ? maskEmail(user.email) : null,
        expiresAt: Date.now() + secondStepExpiryMinutes * 60_000,
      };
      return res.redirect("/login/verify");
    } catch (error) {
      logRouteError("local login attempt", error);
      setBannerCookie("danger", "Unable to log in, please try again soon.", res);
      return res.redirect(`/login`);
    }
  });

  app.get("/login/verify", async function (req, res) {
    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    const pending = readPendingLogin(req);
    if (!pending || req.session.user) return res.redirect("/login");

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("session/loginVerify", {
      pageTitle: `Finish Signing In`,
      config: config,
      req: req,
      features: features,
      globalImage: await getGlobalImage(),
      announcementWeb: await getWebAnnouncement(),
      method: pending.method,
      email: pending.email,
      expiryMinutes: secondStepExpiryMinutes,
    }));
    return;
  });

  app.post("/login/verify", async function (req, res) {
    if (!checkRateLimit(req, res, { windowMs: SECOND_STEP_WINDOW_MS, max: 20 })) return;
    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    const pending = readPendingLogin(req);
    if (!pending) return restartLogin(req, res, "Your sign-in timed out. Please start again.");

    // Counted per account, so changing IP address or starting again gives no
    // extra guesses. Only someone who knows the password can use these up.
    const tries = hitBucket(`second-step:${pending.userId}`, SECOND_STEP_WINDOW_MS);
    if (tries.count > MAX_SECOND_STEP_TRIES) {
      return restartLogin(req, res, "Too many wrong codes. Please wait 15 minutes, or sign in with Discord.");
    }

    try {
      const user = await new UserGetter().byUserId(pending.userId);
      if (!user || webLoginBlockReason(user)) {
        return restartLogin(req, res, "We couldn't sign you in. Please contact the team for assistance.");
      }

      const { first, second, third, fourth, fifth, sixth, recoveryCode } = req.body;
      const code = [first, second, third, fourth, fifth, sixth].join("").trim();
      const usedRecoveryCode = pending.method === "app" && Boolean(recoveryCode);
      let accepted;
      if (usedRecoveryCode) accepted = await consumeRecoveryCode(user.userId, recoveryCode);
      else if (pending.method === "app") accepted = await verifyAppCode(user.userId, code);
      else accepted = await verifyLoginCode(user.userId, code);

      if (!accepted) {
        setBannerCookie("danger", "That code isn't right, has expired or was already used.", res);
        return res.redirect("/login/verify");
      }

      let message;
      if (usedRecoveryCode) {
        const left = (await getTwoFactor(user.userId))?.recoveryCodesLeft ?? 0;
        message = `Logged in. You have ${left} recovery code${left === 1 ? "" : "s"} left. You can get new ones under Account Security.`;
      }
      return await finishPasswordLogin(req, res, user, { rememberMe: pending.rememberMe, message });
    } catch (error) {
      logRouteError("second sign-in step", error);
      return restartLogin(req, res, "Unable to log in, please try again soon.");
    }
  });

  app.post("/login/verify/resend", async function (req, res) {
    if (!checkRateLimit(req, res, { windowMs: SECOND_STEP_WINDOW_MS, max: 5 })) return;
    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    const pending = readPendingLogin(req);
    if (!pending || pending.method !== "email") return res.redirect("/login");

    try {
      const user = await new UserGetter().byUserId(pending.userId);
      if (!user) return res.redirect("/login");
      if (await sendLoginCode(user)) {
        pending.expiresAt = Date.now() + secondStepExpiryMinutes * 60_000;
        req.session.pendingLogin = pending;
        setBannerCookie("success", "We sent you a new code. Earlier codes no longer work.", res);
      } else {
        setBannerCookie("warning", "Too many codes were sent. Please wait 15 minutes, or sign in with Discord.", res);
      }
    } catch (error) {
      logRouteError("resend login code", error);
      setBannerCookie("danger", "We couldn't send a new code. Please try again soon, or sign in with Discord.", res);
    }
    return res.redirect("/login/verify");
  });

  app.get("/login/discord", async function (req, res) {
    if (!checkRateLimit(req, res, { windowMs: 60_000, max: 20 })) return;

    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    if (req.query.returnTo && typeof req.query.returnTo === "string") {
      const sanitizedReturnTo = isSafeLocalPath(req.query.returnTo) ? req.query.returnTo : null;
      if (sanitizedReturnTo) {
        req.session.returnTo = sanitizedReturnTo;
      }
    }

    // OAuth state: ties the callback to the browser that started the flow so
    // an attacker cannot log a victim into the attacker's Discord account by
    // sending them a crafted /login/callback?code=... link.
    const state = crypto.randomBytes(16).toString("hex");
    req.session.discordLoginState = state;

    // [login-debug] If req.protocol is "http" here, @fastify/session will NOT
    // write the Secure session cookie, so this state never reaches the browser
    // and the callback below rejects every sign-in as "expired". Compare this
    // line with the callback's on one sign-in attempt to localise the fault.
    app.log.warn(
      {
        where: "login/discord",
        protocol: req.protocol,
        xForwardedProto: req.headers["x-forwarded-proto"] || null,
        cookieSecure: req.session?.cookie?.secure,
        hadSessionCookie: Boolean(req.cookies?.sessionId),
      },
      "[login-debug] discord oauth start — stored state in session"
    );

    return res.redirect(buildDiscordAuthorizeUrl(state));
  });

  app.get("/login/callback", async (req, res) => {
    const { code, error: oauthError, state } = req.query;
    const expectedState = req.session?.discordLoginState;
    if (req.session) delete req.session.discordLoginState;

    // Discord sends us back with ?error=access_denied (and no code) when the
    // user declines the consent screen. That is a normal outcome, not a
    // failure — don't log it as one.
    if (oauthError) {
      setBannerCookie("info", "Discord sign-in was cancelled.", res);
      return res.redirect("/login");
    }

    // No code and no error means the callback was hit directly — a bot
    // probing the URL, or a stale bookmark. Nothing to report.
    if (!code) {
      return res.redirect("/login");
    }

    if (!expectedState || typeof state !== "string" || state !== expectedState) {
      // [login-debug] Localises the "expired" loop:
      //  • hadSessionCookie=false → the browser sent no session cookie: it was
      //    never written at /login/discord (almost always protocol!="https" +
      //    Secure cookie) — fix trustProxy / TRUST_PROXY_HOPS.
      //  • hadSessionCookie=true but hadExpectedState=false → the cookie came
      //    back but the session had no stored state: a session-store problem
      //    (e.g. multiple instances without shared/sticky sessions).
      app.log.warn(
        {
          where: "login/callback",
          protocol: req.protocol,
          xForwardedProto: req.headers["x-forwarded-proto"] || null,
          hadSessionCookie: Boolean(req.cookies?.sessionId),
          hadExpectedState: Boolean(expectedState),
          stateParamPresent: typeof state === "string",
        },
        "[login-debug] discord state mismatch — rejecting as expired"
      );
      setBannerCookie("danger", "Discord sign-in expired, please try again.", res);
      return res.redirect("/login");
    }

    try {
      const tokenParams = {
        client_id: process.env.discordClientId,
        client_secret: process.env.discordClientSecret,
        grant_type: "authorization_code",
        code: code,
        redirect_uri: `${process.env.siteAddress}/login/callback`,
        scope: "identify",
      };

      const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(tokenParams).toString(),
      });

      if (!tokenResponse.ok) {
        const errorText = `Failed to obtain access token: ${tokenResponse.status} ${tokenResponse.statusText}`;
        logRouteError("discord token exchange", errorText);
        throw new Error(errorText);
      }

      const tokenData = await tokenResponse.json();
      const userResponse = await fetch("https://discord.com/api/users/@me", {
        headers: {
          Authorization: `${tokenData.token_type} ${tokenData.access_token}`,
        },
      });

      if (!userResponse.ok) {
        const errorText = `Failed to fetch user data: ${userResponse.status} ${userResponse.statusText}`;
        logRouteError("discord user fetch", errorText);
        throw new Error(errorText);
      }

      const userData = await userResponse.json();
      const userGetData = new UserGetter();
      const userLoginData = await userGetData.byDiscordId(userData.id);
      const blockReason = webLoginBlockReason(userLoginData);

      if (blockReason === "disabled") {
        setBannerCookie(
          "danger",
          "Your account is disabled. Please contact the team for assistance.",
          res
        );
        return res.redirect(`/login`);
      }

      // A placeholder (support-bot ghost) row is not a registered account:
      // send its owner through the normal Minecraft link flow instead.
      if (blockReason) {
        // Signed: this value decides which Discord account gets linked to
        // the Minecraft code the visitor enters next, so the browser must not
        // be able to edit it.
        res.setCookie("discordId", String(userData.id), {
          path: "/",
          httpOnly: true,
          sameSite: "lax",
          signed: true,
          maxAge: 10 * 60,
        });

        return res.redirect(`/unregistered`);
      }

      await hydrateUserSession(req, userLoginData);
      delete req.session.passwordReset;

      const returnTo = isSafeLocalPath(req.session.returnTo) ? req.session.returnTo : null;
      if (returnTo) {
        delete req.session.returnTo;
        return res.redirect(returnTo);
      }
      return res.redirect(`${process.env.siteAddress}/`);
    } catch (error) {
      logRouteError("discord OAuth callback", error);
      setBannerCookie("danger", "Discord authentication failed.", res);
      return res.redirect(`/login`);
    }
  });

  app.get("/forgot-password", async function (req, res) {
    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    if (req.session.user) {
      return res.redirect(`/`);
    }

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("session/forgotPassword", {
      pageTitle: `Forgot Password`,
      config: config,
      req: req,
      features: features,
      globalImage: await getGlobalImage(),
      announcementWeb: await getWebAnnouncement(),
    }));
    return;
  });

  app.post("/forgot-password", async function (req, res) {
    // Each hit may send an email; throttle so one client cannot mail-bomb a
    // user or probe the timing difference between known and unknown accounts.
    if (!checkRateLimit(req, res, { windowMs: 15 * 60_000, max: 5 })) return;
    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    if (req.session.user) {
      return res.redirect(`/`);
    }

    const identifier = req.body.identifier ? req.body.identifier.trim() : "";

    if (!identifier) {
      setBannerCookie(
        "warning",
        "Please provide a username or email address.",
        res
      );
      return res.redirect(`/forgot-password`);
    }

    try {
      const userGetter = new UserGetter();
      const user = await userGetter.byUsernameOrEmail(identifier);

      // Same gate as the staff-triggered reset: never mail a code to an
      // unverified (e.g. staff-changed) address or for a disabled account.
      if (isPublicPasswordResetEligible(user)) {
        const code = await generateVerificationCode();
        const expiresAt = new Date(
          Date.now() + passwordResetExpiryMinutes * 60 * 1000
        );

        await createPasswordResetRequest(user.userId, code, expiresAt);

        await sendMail(
          user.email,
          `Reset your ${config.siteConfiguration.siteName} password`,
          "passwordResetCode.ejs",
          {
            username: user.username,
            code,
            expiryMinutes: passwordResetExpiryMinutes,
            siteAddress: process.env.siteAddress,
            siteName: config.siteConfiguration.siteName,
          }
        );

        req.session.passwordReset = {
          userId: user.userId,
          username: user.username,
          email: user.email,
          stage: "CODE",
        };
      } else {
        req.session.passwordReset = {
          stage: "CODE",
        };
      }

      setBannerCookie(
        "success",
        "If an account exists with those details, we've emailed a verification code.",
        res
      );

      return res.redirect(`/forgot-password/verify`);
    } catch (error) {
      logRouteError("start password reset", error);
      setBannerCookie(
        "danger",
        "We couldn't start a password reset right now. Please try again soon.",
        res
      );
      return res.redirect(`/forgot-password`);
    }
  });

  /**
   * Check a reset code in a browser that did not ask for it, which is how a
   * code sent by staff (api/routes/adminUsers.js) arrives. The email links to
   * /forgot-password/verify, and without this the only way on was to ask for a
   * second code, which deletes the first. Every refusal reads the same, so
   * this does not say whether an account exists or has a code waiting.
   */
  async function verifyResetCodeFor(identifier, req, res) {
    const code = typeof req.body.code === "string" ? req.body.code.trim() : "";
    try {
      const user = code ? await new UserGetter().byUsernameOrEmail(identifier) : null;
      if (isPublicPasswordResetEligible(user) && (await verifyPasswordResetCode(user.userId, code)).valid) {
        req.session.passwordReset = {
          userId: user.userId,
          username: user.username,
          email: user.email,
          stage: "RESET",
        };
        setBannerCookie("success", "Code verified! You can now choose a new password.", res);
        return res.redirect(`/forgot-password/reset`);
      }
      setBannerCookie("danger", "We couldn't verify that code.", res);
    } catch (error) {
      logRouteError("verify password reset code", error);
      setBannerCookie("danger", "We couldn't verify that code right now. Please try again soon.", res);
    }
    return res.redirect(`/forgot-password/verify`);
  }

  app.get("/forgot-password/verify", async function (req, res) {
    if (!checkRateLimit(req, res, { windowMs: 15 * 60_000, max: 10 })) return;

    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    const passwordReset = req.session.passwordReset;

    // No reset was started in this browser: the code may be one that staff
    // sent, so the page also asks whose account it is for.
    const needsIdentifier = !passwordReset || passwordReset.stage !== "CODE";

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("session/forgotPasswordVerify", {
      needsIdentifier,
      pageTitle: `Verify Reset Code`,
      config: config,
      req: req,
      features: features,
      globalImage: await getGlobalImage(),
      announcementWeb: await getWebAnnouncement(),
      // Never name the account: it is only known when one matched, so
      // showing it would confirm the account exists.
      username: null,
      expiryMinutes: passwordResetExpiryMinutes,
    }));
    return;
  });

  app.post("/forgot-password/verify", async function (req, res) {
    if (!checkRateLimit(req, res, { windowMs: 15 * 60_000, max: 10 })) return;

    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    const passwordReset = req.session.passwordReset;

    if (!passwordReset || passwordReset.stage !== "CODE") {
      const identifier = typeof req.body.identifier === "string" ? req.body.identifier.trim() : "";
      if (identifier) return verifyResetCodeFor(identifier, req, res);

      setBannerCookie(
        "danger",
        "Your reset request could not be found. Please start again.",
        res
      );
      return res.redirect(`/forgot-password`);
    }

    const code = req.body.code ? req.body.code.trim() : "";

    if (!code) {
      setBannerCookie("warning", "Please enter the verification code.", res);
      return res.redirect(`/forgot-password/verify`);
    }

    if (!passwordReset.userId) {
      setBannerCookie("danger", "We couldn't verify that code.", res);
      return res.redirect(`/forgot-password/verify`);
    }

    try {
      const verification = await verifyPasswordResetCode(
        passwordReset.userId,
        code
      );

      if (!verification.valid) {
        let message = "We couldn't verify that code.";

        if (verification.reason === "expired") {
          message = "That code has expired. Please request a new password reset.";
        } else if (verification.reason === "consumed") {
          message = "That code has already been used. Please request a new password reset.";
        }

        setBannerCookie("danger", message, res);
        return res.redirect(`/forgot-password/verify`);
      }

      req.session.passwordReset.stage = "RESET";

      setBannerCookie(
        "success",
        "Code verified! You can now choose a new password.",
        res
      );
      return res.redirect(`/forgot-password/reset`);
    } catch (error) {
      logRouteError("verify password reset code", error);
      setBannerCookie(
        "danger",
        "We couldn't verify that code right now. Please try again soon.",
        res
      );
      return res.redirect(`/forgot-password/verify`);
    }
  });

  app.get("/forgot-password/reset", async function (req, res) {
    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    const passwordReset = req.session.passwordReset;

    if (
      !passwordReset ||
      passwordReset.stage !== "RESET" ||
      !passwordReset.userId
    ) {
      return res.redirect(`/forgot-password`);
    }

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("session/resetPassword", {
      pageTitle: `Choose a New Password`,
      config: config,
      req: req,
      features: features,
      globalImage: await getGlobalImage(),
      announcementWeb: await getWebAnnouncement(),
    }));
    return;
  });

  app.post("/forgot-password/reset", async function (req, res) {
    if (!await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))
      return;

    const passwordReset = req.session.passwordReset;

    if (
      !passwordReset ||
      passwordReset.stage !== "RESET" ||
      !passwordReset.userId
    ) {
      setBannerCookie(
        "danger",
        "Your reset request could not be found. Please start again.",
        res
      );
      return res.redirect(`/forgot-password`);
    }

    const password = req.body.password || "";
    const confirmPassword = req.body.confirmPassword || "";

    if (!password || !confirmPassword) {
      setBannerCookie("warning", "Please complete all password fields.", res);
      return res.redirect(`/forgot-password/reset`);
    }

    if (password !== confirmPassword) {
      setBannerCookie("danger", "Passwords do not match.", res);
      return res.redirect(`/forgot-password/reset`);
    }

    if (!passwordRequirements.test(password)) {
      setBannerCookie(
        "warning",
        "Password must be at least 8 characters and include uppercase, lowercase and a number.",
        res
      );
      return res.redirect(`/forgot-password/reset`);
    }

    try {
      const passwordHash = await bcrypt.hash(password, 12);
      await updateUserPassword(passwordReset.userId, passwordHash);

      // A reset is usually a response to a suspected compromise: every other
      // session this account holds must stop working now, not in 7 days.
      try {
        await destroySessionsForUser(passwordReset.userId);
      } catch (destroyError) {
        logRouteError("invalidate sessions after password reset", destroyError);
      }

      delete req.session.passwordReset;

      setBannerCookie(
        "success",
        "Your password has been reset. You can now sign in.",
        res
      );
      return res.redirect(`/login`);
    } catch (error) {
      logRouteError("complete password reset", error);
      setBannerCookie(
        "danger",
        "We couldn't reset your password right now. Please try again soon.",
        res
      );
      return res.redirect(`/forgot-password/reset`);
    }
  });

  app.get("/register", async function (req, res) {
    if (!await isFeatureWebRouteEnabled(app, features.web.register, req, res, features))
      return;

    if (req.session.user) {
      return res.redirect(`/`);
    }

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("session/register", {
      pageTitle: `Register`,
      config: config,
      req: req,
      features: features,
      globalImage: await getGlobalImage(),
      announcementWeb: await getWebAnnouncement(),
    }));
    return;
  });

  app.post("/register", async function (req, res) {
    if (!checkRateLimit(req, res, { windowMs: 15 * 60_000, max: 5 })) return;

    if (!await isFeatureWebRouteEnabled(app, features.web.register, req, res, features))
      return;

    const username = req.body.username ? req.body.username.trim() : "";
    const email = normaliseEmail(req.body.email);
    const password = req.body.password || "";

    if (!username || !email || !password) {
      setBannerCookie("warning", "All fields are required.", res);
      return res.redirect(`/register`);
    }

    if (!passwordRequirements.test(password)) {
      setBannerCookie(
        "warning",
        "Password must be at least 8 characters and include uppercase, lowercase and a number.",
        res
      );
      return res.redirect(`/register`);
    }

    try {
      const userGetter = new UserGetter();
      const existingUsername = await userGetter.byUsername(username);

      let formattedUuid;
      const isBedrock = username.startsWith(".");

      if (isBedrock) {
        // Bedrock players (Floodgate prefix) are not in the Mojang API.
        // Look up their UUID from the server database instead.
        formattedUuid = await userGetter.getBedrockUuid(username);

        if (!formattedUuid) {
          setBannerCookie(
            "danger",
            "We could not find that Bedrock username. Make sure you have joined the server at least once.",
            res
          );
          return res.redirect(`/register`);
        }
      } else {
        const profileResponse = await fetch(
          `https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(username)}`
        );

        if (profileResponse.status === 204 || profileResponse.status === 404) {
          setBannerCookie("danger", "We could not find that Minecraft username.", res);
          return res.redirect(`/register`);
        }

        if (!profileResponse.ok) {
          throw new Error("Failed to validate Minecraft username");
        }

        const profileData = await profileResponse.json();
        formattedUuid = formatMojangUuid(profileData.id);
      }

      if (!formattedUuid) {
        setBannerCookie("danger", "Invalid Minecraft UUID returned.", res);
        return res.redirect(`/register`);
      }

      const existingUuidUserRaw = await userGetter.byUUID(formattedUuid);

      // Placeholder ("ghost") rows are created when a Discord user opens a
      // support ticket before linking a Minecraft account. They must not
      // block a genuine registration, but they are NOT merged here: a ghost's
      // username is just a self-chosen Discord handle, so a name match proves
      // nothing about who owns that Discord account. The ghost is absorbed
      // later when its owner links Discord via OAuth (profile link flow).
      const existingUuidUser =
        existingUuidUserRaw && !existingUuidUserRaw.is_placeholder
          ? existingUuidUserRaw
          : null;

      // Ghost UUIDs come from MySQL UUID(), so this should never happen; if
      // it does, a new row would hit users.uuid UNIQUE and promoting the
      // ghost would hand its Discord link to the registrant.
      if (existingUuidUserRaw && existingUuidUserRaw.is_placeholder) {
        setBannerCookie(
          "danger",
          "This Minecraft account can't be registered automatically. Please contact the team.",
          res
        );
        return res.redirect(`/register`);
      }

      // A real (non-placeholder) username row still blocks registration.
      const blockingUsername =
        existingUsername && !existingUsername.is_placeholder ? existingUsername : null;

      if (
        blockingUsername &&
        (!existingUuidUser || blockingUsername.userId !== existingUuidUser.userId)
      ) {
        setBannerCookie("danger", "That username is already registered.", res);
        return res.redirect(`/register`);
      }

      // Only two kinds of existing row may be (re)claimed from this public
      // form: a bare profile row created when the player first joined the
      // server, or a local registration that never got past email
      // verification. Anything that already belongs to someone -- a Discord
      // link, a completed registration, a verified email -- must not have its
      // credentials overwritten here, or anyone who knows a player's username
      // could take over that account (the old check let a Discord-registered
      // user through because they had no password_hash yet).
      if (
        existingUuidUser &&
        (existingUuidUser.discordId ||
          existingUuidUser.account_registered ||
          existingUuidUser.email_verified)
      ) {
        setBannerCookie("danger", "An account already exists for this Minecraft player.", res);
        return res.redirect(`/register`);
      }

      if (!existingUuidUser) {
        // Ghost rows carry a Discord handle as username, so they must not
        // satisfy the "has joined the server" check.
        const hasJoinedServer = await userGetter.hasJoined(
          username,
          formattedUuid,
          { includePlaceholders: false }
        );

        if (!hasJoinedServer) {
          setBannerCookie(
            "danger",
            "You need to join the Minecraft server before creating a website account.",
            res
          );
          return res.redirect(`/register`);
        }
      }

      const existingEmail = await userGetter.byEmail(email);
      if (
        existingEmail &&
        existingEmail.password_hash &&
        existingEmail.account_registered &&
        (!existingUuidUser || existingEmail.userId !== existingUuidUser.userId)
      ) {
        setBannerCookie("danger", "That email address is already in use.", res);
        return res.redirect(`/register`);
      }

      const passwordHash = await bcrypt.hash(password, 12);

      let userId;

      if (existingUuidUser) {
        await updateLocalUserCredentials(existingUuidUser.userId, {
          email,
          passwordHash,
          username,
        });
        userId = existingUuidUser.userId;
      } else {
        const newUser = await createLocalUser({
          uuid: formattedUuid,
          username,
          email,
          passwordHash,
        });
        userId = newUser.userId;
      }

      const verificationCode = await generateVerificationCode();
      const expiresAt = new Date(Date.now() + emailVerificationExpiryMinutes * 60000);
      await createEmailVerification(userId, verificationCode, expiresAt);

      await sendMail(
        email,
        `${config.siteConfiguration.siteName} Email Verification`,
        "verificationCode.ejs",
        {
          username,
          code: verificationCode,
          expiryMinutes: emailVerificationExpiryMinutes,
          siteName: config.siteConfiguration.siteName,
        }
      );

      req.session.pendingRegistration = {
        userId,
        username,
        email,
        passwordHash,
        stage: "EMAIL",
      };

      setBannerCookie("success", "We sent a verification code to your email.", res);
      return res.redirect(`/register/verify-email`);
    } catch (error) {
      logRouteError("start registration", error);
      setBannerCookie("danger", "We were unable to create your account.", res);
      return res.redirect(`/register`);
    }
  });

  app.get("/register/verify-email", async function (req, res) {
    if (!await isFeatureWebRouteEnabled(app, features.web.register, req, res, features))
      return;

    const pendingRegistration = req.session.pendingRegistration;

    if (!pendingRegistration || !pendingRegistration.userId) {
      setBannerCookie("warning", "Start by creating an account first.", res);
      return res.redirect(`/register`);
    }

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("session/registerVerifyEmail", {
      pageTitle: `Verify Email`,
      config: config,
      req: req,
      features: features,
      globalImage: await getGlobalImage(),
      announcementWeb: await getWebAnnouncement(),
      email: pendingRegistration.email,
      expiryMinutes: emailVerificationExpiryMinutes,
    }));
    return;
  });

  app.post("/register/verify-email", async function (req, res) {
    if (!checkRateLimit(req, res, { windowMs: 15 * 60_000, max: 10 })) return;

    if (!await isFeatureWebRouteEnabled(app, features.web.register, req, res, features))
      return;

    const pendingRegistration = req.session.pendingRegistration;
    if (!pendingRegistration || !pendingRegistration.userId) {
      setBannerCookie("warning", "Start by creating an account first.", res);
      return res.redirect(`/register`);
    }

    const code = [
      req.body.first,
      req.body.second,
      req.body.third,
      req.body.fourth,
      req.body.fifth,
      req.body.sixth,
    ]
      .join("")
      .trim();

    if (code.length !== 6) {
      setBannerCookie("danger", "Please enter the 6 digit code from your email.", res);
      return res.redirect(`/register/verify-email`);
    }

    try {
      if (!(await registrationIsCurrent(pendingRegistration))) {
        delete req.session.pendingRegistration;
        setBannerCookie("danger", "Your sign-up details were changed. Please start again.", res);
        return res.redirect(`/register`);
      }

      const verificationResult = await verifyEmailCode(pendingRegistration.userId, code);

      if (!verificationResult.valid) {
        setBannerCookie("danger", "That verification code is invalid or expired.", res);
        return res.redirect(`/register/verify-email`);
      }

      await markEmailVerified(pendingRegistration.userId);
      req.session.pendingRegistration.stage = "MINECRAFT";

      setBannerCookie(
        "success",
        "Email verified! Now verify your Minecraft account.",
        res
      );
      return res.redirect(`/register/minecraft`);
    } catch (error) {
      logRouteError("verify registration email", error);
      setBannerCookie("danger", "We were unable to verify that code.", res);
      return res.redirect(`/register/verify-email`);
    }
  });

  app.post("/register/verify-email/resend", async function (req, res) {
    if (!checkRateLimit(req, res, { windowMs: 15 * 60_000, max: 3 })) return;

    if (!await isFeatureWebRouteEnabled(app, features.web.register, req, res, features))
      return;

    const pendingRegistration = req.session.pendingRegistration;
    if (!pendingRegistration || !pendingRegistration.userId || !pendingRegistration.email) {
      setBannerCookie("warning", "Start by creating an account first.", res);
      return res.redirect(`/register`);
    }

    try {
      await sendRegistrationVerificationCode(
        pendingRegistration.userId,
        pendingRegistration.username,
        pendingRegistration.email
      );
      setBannerCookie("success", "We sent a new verification code to your email.", res);
    } catch (error) {
      logRouteError("resend registration email", error);
      setBannerCookie("danger", "We couldn't send a new code right now. Please try again soon.", res);
    }
    return res.redirect(`/register/verify-email`);
  });

  app.get("/register/minecraft", async function (req, res) {
    if (!await isFeatureWebRouteEnabled(app, features.web.register, req, res, features))
      return;

    const pendingRegistration = req.session.pendingRegistration;

    if (!pendingRegistration || !pendingRegistration.userId) {
      setBannerCookie("warning", "Start by creating an account first.", res);
      return res.redirect(`/register`);
    }

    if (pendingRegistration.stage !== "MINECRAFT") {
      setBannerCookie("warning", "Please verify your email before continuing.", res);
      return res.redirect(`/register/verify-email`);
    }

    const fetchURL = `${process.env.siteAddress}/api/server/get?type=VERIFICATION`;
    const response = await fetch(fetchURL, {
      headers: internalApiHeaders(),
    });
    const apiData = await response.json();

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("session/registerMinecraft", {
      pageTitle: `Verify Minecraft`,
      config: config,
      req: req,
      apiData: apiData,
      features: features,
      globalImage: await getGlobalImage(),
      announcementWeb: await getWebAnnouncement(),
      pendingUserId: pendingRegistration.userId,
      pendingUsername: pendingRegistration.username || null,
    }));
    return;
  });

  app.post("/register/minecraft", async function (req, res) {
    // The in-game code is a 6-digit global lookup; without a throttle it is
    // brute-forceable from a pending registration.
    if (!checkRateLimit(req, res, { windowMs: 15 * 60_000, max: 10 })) return;
    if (!await isFeatureWebRouteEnabled(app, features.web.register, req, res, features))
      return;

    const pendingRegistration = req.session.pendingRegistration;

    if (!pendingRegistration || !pendingRegistration.userId) {
      setBannerCookie("warning", "Start by creating an account first.", res);
      return res.redirect(`/register`);
    }

    // The email step must be finished first, or an unproven address would
    // end up on a completed account.
    if (pendingRegistration.stage !== "MINECRAFT") {
      setBannerCookie("warning", "Please verify your email to continue.", res);
      return res.redirect(`/register/verify-email`);
    }

    const code = [
      req.body.first,
      req.body.second,
      req.body.third,
      req.body.fourth,
      req.body.fifth,
      req.body.sixth,
    ]
      .join("")
      .trim();

    if (code.length !== 6) {
      setBannerCookie("danger", "Please enter the 6 digit code from the Minecraft server.", res);
      return res.redirect(`/register/minecraft`);
    }

    try {
      const userLinkData = new UserLinkGetter();
      const linkUser = await userLinkData.getUserByCode(code);

      if (!linkUser || linkUser.userId !== pendingRegistration.userId) {
        setBannerCookie(
          "danger",
          "That verification code does not match your account.",
          res
        );
        return res.redirect(`/register/minecraft`);
      }

      if (webLoginBlockReason(linkUser)) {
        delete req.session.pendingRegistration;
        setBannerCookie(
          "danger",
          "Your account is disabled. Please contact the team for assistance.",
          res
        );
        return res.redirect(`/login`);
      }

      await userLinkData.markWebsiteRegistrationComplete(linkUser.uuid);
      await markAccountRegistered(pendingRegistration.userId);

      await hydrateUserSession(req, linkUser);
      delete req.session.pendingRegistration;

      setBannerCookie("success", "Your account has been verified!", res);
      return res.redirect(`${process.env.siteAddress}/`);
    } catch (error) {
      logRouteError("verify Minecraft registration", error);
      setBannerCookie("danger", "Unable to verify that code right now.", res);
      return res.redirect(`/register/minecraft`);
    }
  });

  app.get("/unregistered", async function (req, res) {
    if (!await isFeatureWebRouteEnabled(app, features.web.register, req, res, features))
      return;

    const discordId = readSignedDiscordId(req);
    if (!discordId) return res.redirect(`/`);

    const fetchURL = `${process.env.siteAddress}/api/server/get?type=VERIFICATION`;
    const response = await fetch(fetchURL, {
      headers: internalApiHeaders(),
    });
    const apiData = await response.json();

    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("session/unregistered", {
      pageTitle: `Unregistered`,
      config: config,
      req: req,
      apiData: apiData,
      features: features,
      globalImage: await getGlobalImage(),
      announcementWeb: await getWebAnnouncement(),
      discordId: discordId,
    }));
    return;
  });

  app.get("/auth/refresh-session", async function (req, res) {
    if (!req.session?.user) {
      return res.redirect("/login");
    }

    try {
      const userGetter = new UserGetter();
      const userData = await userGetter.byUserId(req.session.user.userId);

      if (!userData) {
        setBannerCookie("error", "Could not refresh session: user not found.", res);
        return res.redirect("/dashboard");
      }

      if (webLoginBlockReason(userData)) {
        await req.session.destroy();
        setBannerCookie("danger", "Your account is disabled. Please contact the team for assistance.", res);
        return res.redirect("/login");
      }

      const withoutSecondStep = Boolean(req.session.user.withoutSecondStep);
      // Before hydrating: that starts a new session, and this one must end.
      if (withoutSecondStep && staffNeedSecondStep(await getUserPermissions(userData), features)) {
        await req.session.destroy();
        setBannerCookie("info", "You now have staff access. Please sign in again to confirm it's you.", res);
        return res.redirect("/login");
      }
      await hydrateUserSession(req, userData, { withoutSecondStep });
      setBannerCookie("success", "Permissions refreshed successfully.", res);
    } catch (err) {
      logRouteError("refresh session", err);
      setBannerCookie("error", "Failed to refresh permissions. Please try logging out and back in.", res);
    }

    // Only follow the referer when it points back into this site.
    let returnTo = "/dashboard";
    try {
      const referer = new URL(req.headers.referer || "", process.env.siteAddress);
      const site = new URL(process.env.siteAddress);
      if (referer.origin === site.origin && isSafeLocalPath(referer.pathname + referer.search)) {
        returnTo = referer.pathname + referer.search;
      }
    } catch {
      // malformed referer: fall through to the dashboard
    }
    return res.redirect(returnTo);
  });

  app.get("/logout", async function (req, res) {
    try {
      await req.session.destroy();
      setBannerCookie("success", lang.session.userLogout, res);
      res.redirect(`${process.env.siteAddress}/`);
    } catch (err) {
      logRouteError("destroy session during logout", err);
      throw err;
    }
  });
}
