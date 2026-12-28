/**
 * routes/accountSecurityRoutes.js
 *
 * /account/security: turn the authenticator app for password sign-ins on or
 * off, and replace recovery codes. The sign-in step itself is in
 * routes/sessionRoutes.js. Every change needs the account's password.
 */
import bcrypt from "bcrypt";
import qrcode from "qrcode-generator";
import { generateLog, getGlobalImage, isFeatureWebRouteEnabled, setBannerCookie } from "../api/common.js";
import { getWebAnnouncement } from "../controllers/announcementController.js";
import {
  consumeRecoveryCode,
  disableTwoFactor,
  enableTwoFactor,
  getTwoFactor,
  replaceRecoveryCodes,
  verifyAppCode,
} from "../controllers/twoFactorController.js";
import { UserGetter } from "../controllers/userController.js";
import { decryptSecret, encryptSecret, generateSecret, matchingStep, setupUri } from "../lib/twoFactor.mjs";
import { allowUserAction } from "../lib/userRateLimit.mjs";

const PAGE = "/account/security";
const SETUP_LIFETIME_MS = 15 * 60_000;

function qrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
}

export default function accountSecurityRoutes(app, config, features) {
  async function render(req, res, account, extra = {}) {
    const setup = readSetup(req);
    const uri = setup && setupUri(setup, account.username, config.siteConfiguration.siteName);
    res
      .header("content-type", "text/html; charset=utf-8")
      .header("cache-control", "no-store")
      .send(
        await app.view("session/accountSecurity", {
          pageTitle: "Account Security",
          config,
          req,
          features,
          globalImage: await getGlobalImage(),
          announcementWeb: await getWebAnnouncement(),
          hasPassword: Boolean(account.password_hash),
          twoFactor: await getTwoFactor(account.userId),
          setup: setup ? { secret: setup.match(/.{1,4}/g).join(" "), uri, qr: qrSvg(uri) } : null,
          recoveryCodes: null,
          ...extra,
        })
      );
  }

  /** The secret being set up in this session, or null when none or too old. */
  function readSetup(req) {
    const pending = req.session.twoFactorSetup;
    if (!pending) return null;
    if (Date.now() > pending.expiresAt) {
      delete req.session.twoFactorSetup;
      return null;
    }
    return decryptSecret(pending.secret);
  }

  /** The signed-in account, or null once this has answered the request. */
  async function loadAccount(req, res) {
    if (!(await isFeatureWebRouteEnabled(app, features.web.login, req, res, features))) return null;
    if (!req.session?.user) {
      res.redirect(`/login?returnTo=${encodeURIComponent(PAGE)}`);
      return null;
    }
    const account = await new UserGetter().byUserId(req.session.user.userId);
    if (!account) {
      // The row behind this session is gone (deleted or merged). Answer the
      // request: returning null without one left it hanging.
      await req.session.destroy();
      res.redirect("/login");
      return null;
    }
    return account;
  }

  function goBack(res, type, message) {
    setBannerCookie(type, message, res);
    return res.redirect(PAGE);
  }

  /** loadAccount plus the password check every change needs. */
  async function confirmPassword(req, res) {
    const account = await loadAccount(req, res);
    if (!account || !allowUserAction(req, res, "accountSecurity", PAGE)) return null;
    if (account.password_hash && (await bcrypt.compare(String(req.body?.password || ""), account.password_hash))) {
      return account;
    }
    goBack(res, "danger", "That password isn't right.");
    return null;
  }

  /** For changes once it is on: the password, plus an app or recovery code. */
  async function confirmPasswordAndCode(req, res) {
    const account = await confirmPassword(req, res);
    if (!account) return null;
    const code = String(req.body.code || "").replace(/\s/g, "");
    if ((await verifyAppCode(account.userId, code)) || (await consumeRecoveryCode(account.userId, code))) return account;
    goBack(res, "danger", "That code isn't right, or was already used.");
    return null;
  }

  const log = (account, type, description) =>
    generateLog(account.userId, type, "users", description).catch((error) =>
      console.error("[two-step] Could not write the audit log:", error)
    );

  app.get(PAGE, async (req, res) => {
    const account = await loadAccount(req, res);
    if (account) await render(req, res, account);
    return res;
  });

  app.post(`${PAGE}/start`, async (req, res) => {
    const account = await confirmPassword(req, res);
    if (!account) return res;
    if (await getTwoFactor(account.userId)) return goBack(res, "info", "Your authenticator app is already on.");
    req.session.twoFactorSetup = {
      secret: encryptSecret(generateSecret()),
      expiresAt: Date.now() + SETUP_LIFETIME_MS,
    };
    return res.redirect(PAGE);
  });

  app.post(`${PAGE}/cancel`, async (req, res) => {
    if (req.session?.user) delete req.session.twoFactorSetup;
    return res.redirect(PAGE);
  });

  app.post(`${PAGE}/confirm`, async (req, res) => {
    const account = await loadAccount(req, res);
    if (!account || !allowUserAction(req, res, "accountSecurity", PAGE)) return res;
    const secret = readSetup(req);
    if (!secret) return goBack(res, "warning", "That setup ran out of time. Please start again.");
    if (await getTwoFactor(account.userId)) {
      delete req.session.twoFactorSetup;
      return goBack(res, "info", "Your authenticator app is already on.");
    }

    const step = matchingStep(secret, String(req.body?.code || "").replace(/\s/g, ""));
    if (step === null) {
      return goBack(res, "danger", "That code isn't right. Check your phone's clock is set automatically, then try the newest code.");
    }
    const recoveryCodes = await enableTwoFactor(account.userId, secret, step);
    delete req.session.twoFactorSetup;
    await log(account, "TWO_STEP_ENABLED", "Turned on an authenticator app for sign-in");
    await render(req, res, account, { recoveryCodes });
    return res;
  });

  app.post(`${PAGE}/recovery-codes`, async (req, res) => {
    const account = await confirmPasswordAndCode(req, res);
    if (!account) return res;
    const recoveryCodes = await replaceRecoveryCodes(account.userId);
    await log(account, "TWO_STEP_RECOVERY_CODES", "Created new recovery codes");
    await render(req, res, account, { recoveryCodes });
    return res;
  });

  app.post(`${PAGE}/disable`, async (req, res) => {
    const account = await confirmPasswordAndCode(req, res);
    if (!account) return res;
    await disableTwoFactor(account.userId);
    await log(account, "TWO_STEP_DISABLED", "Turned off the authenticator app for sign-in");
    return goBack(res, "success", "Your authenticator app is off.");
  });
}
