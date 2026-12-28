/**
 * routes/dashboard/users.js
 *
 * Staff "Community -> Users" dashboard: search/filter/paginate players,
 * inspect their real website account state, and perform audited account
 * recovery actions. Proxies to the /admin/users* API (api/routes/adminUsers.js)
 * the same way routes/dashboard/badges.js proxies to /admin/badges.
 *
 *   GET  /dashboard/users                              — list
 *   GET  /dashboard/users/:userId                      — detail
 *   POST /dashboard/users/:userId/reveal-email         — reveal full email (audited)
 *   POST /dashboard/users/:userId/reset-password       — trigger password reset (audited)
 *   POST /dashboard/users/:userId/resend-verification  — resend verification email (audited)
 *   POST /dashboard/users/:userId/change-email         — change login email (audited)
 *   POST /dashboard/users/:userId/reset-two-step     - turn off a lost authenticator app (audited)
 *   GET  /dashboard/users/search                       — lightweight autocomplete for other screens
 */

import {
  getGlobalImage,
  hasPermission,
  generateLog,
  internalApiHeaders,
} from "../../api/common.js";
import { canViewUserTickets, getStaffUserTickets } from "../../services/userTicketService.js";
import { disableTwoFactor, getTwoFactor } from "../../controllers/twoFactorController.js";
import { getWebAnnouncement } from "../../controllers/announcementController.js";
import { maskEmail, hasPermissionSilent } from "../../controllers/userAccountState.js";
import { UserGetter, getUserPermissions } from "../../controllers/userController.js";
import { hasPermission as holdsNode } from "../../lib/discord/permissions.mjs";

/**
 * Whether the acting staff member may take over-style recovery actions on a
 * target account. Changing an email and then triggering a reset is, in
 * effect, a login as that user, so it is refused when the target holds any
 * permission the actor does not (e.g. an admin, or the site owner holding
 * `*`). The actor may never do it to themselves either -- their own account
 * has a normal self-service flow.
 */
async function mayRecoverAccount(req, targetUserId) {
  const actor = req.session?.user;
  if (!actor || Number(actor.userId) === Number(targetUserId)) return false;
  const target = await new UserGetter().byUserId(targetUserId);
  if (!target) return true; // the API will answer "User not found"
  const targetPermissions = await getUserPermissions(target);
  // An unreadable permission list is not an empty one: refuse rather than
  // treat an admin as holding nothing.
  if (targetPermissions?.lookupFailed) return false;
  const actorPermissions = Array.isArray(actor.permissions) ? actor.permissions : [];
  return (targetPermissions || []).every((node) => holdsNode(actorPermissions, node));
}

const VIEW_PERMISSION = "zander.web.users";
const EMAIL_PERMISSION = "zander.web.users.email";
const MANAGE_PERMISSION = "zander.web.users.manage";

async function proxyToApi(fetch, method, path, body) {
  // Only declare a JSON body when there is one. Fastify rejects an empty body
  // sent as application/json (FST_ERR_CTP_EMPTY_JSON_BODY), and because
  // /admin/* is outside /api/ the error handler answers with an HTML page --
  // so the body-less POSTs (reset-password, resend-verification) always failed.
  const res = await fetch(`${process.env.siteAddress}${path}`, {
    method,
    headers: internalApiHeaders(body ? { "Content-Type": "application/json" } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${method} ${path} returned HTTP ${res.status} (non-JSON response)`);
  }
}

export default function dashboardUsersRoute(app, fetch, config, db, features, lang) {
  // =========================================================================
  // GET /dashboard/users — list
  // =========================================================================
  app.get("/dashboard/users", async function (req, res) {
    if (!await hasPermission(VIEW_PERMISSION, req, res, features)) return;

    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = 25;
    const filters = {
      search: req.query.search || "",
      platform: req.query.platform || "",
      accountState: req.query.accountState || "",
      emailStatus: req.query.emailStatus || "",
      discordStatus: req.query.discordStatus || "",
      disabledStatus: req.query.disabledStatus || "",
    };

    const queryString = new URLSearchParams({
      page: String(page),
      limit: String(limit),
      // Only staff who may see emails can search by one.
      ...(hasPermissionSilent(EMAIL_PERMISSION, req.session?.user?.permissions) ? { searchEmail: "1" } : {}),
      ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)),
    }).toString();

    let listData = { success: false, data: [], total: 0 };
    let statsData = { success: false, data: null };
    try {
      [listData, statsData] = await Promise.all([
        proxyToApi(fetch, "GET", `/admin/users?${queryString}`),
        proxyToApi(fetch, "GET", `/admin/users/stats`),
      ]);
    } catch (error) {
      console.error("[dashboard/users] Failed to fetch users list:", error);
    }

    const rows = (listData.data || []).map((user) => ({
      ...user,
      maskedEmail: maskEmail(user.email),
    }));

    const total = listData.total || 0;
    const totalPages = Math.max(Math.ceil(total / limit), 1);

    const [globalImage, announcementWeb] = await Promise.all([getGlobalImage(), getWebAnnouncement()]);
    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/users/index", {
        pageTitle: "Dashboard - Users",
        config,
        req,
        features,
        rows,
        stats: statsData.data,
        page,
        limit,
        total,
        totalPages,
        filters,
        globalImage,
        announcementWeb,
      })
    );
    return;
  });

  // Lightweight autocomplete for other screens (Ranks/Badges/Support Tickets)
  // to link into the canonical user view. Registered before the parameterized
  // :userId route so Fastify prefers the static segment.
  app.get("/dashboard/users/search", async function (req, res) {
    if (!await hasPermission(VIEW_PERMISSION, req, res, features)) return;

    const q = (req.query.q || "").trim();
    if (!q || q.length < 2) return res.send({ results: [] });

    try {
      const data = await proxyToApi(fetch, "GET", `/admin/users?search=${encodeURIComponent(q)}&limit=8${hasPermissionSilent(EMAIL_PERMISSION, req.session?.user?.permissions) ? "&searchEmail=1" : ""}`);
      const results = (data.data || []).map((user) => ({
        userId: user.userId,
        username: user.username,
        accountState: user.accountState,
      }));
      return res.send({ results });
    } catch (error) {
      console.error("[dashboard/users] search error:", error);
      if (!res.sent) return res.status(500).send({ results: [] });
    }
  });

  // =========================================================================
  // GET /dashboard/users/:userId — detail
  // =========================================================================
  app.get("/dashboard/users/:userId", async function (req, res) {
    if (!await hasPermission(VIEW_PERMISSION, req, res, features)) return;

    const userId = parseInt(req.params.userId, 10);
    if (!userId) return res.redirect("/dashboard/users");

    let user = null;
    try {
      // Never request revealEmail=true on initial page load — the email
      // stays masked until the staff member explicitly clicks "Reveal".
      const data = await proxyToApi(fetch, "GET", `/admin/users/${userId}`);
      if (data.success) user = data.data;
    } catch (error) {
      console.error("[dashboard/users] Failed to fetch user detail:", error);
    }

    if (!user) {
      return res.redirect("/dashboard/users");
    }

    const sessionPermissions = req.session?.user?.permissions;
    const canRevealEmail = hasPermissionSilent(EMAIL_PERMISSION, sessionPermissions);
    const canManage = hasPermissionSilent(MANAGE_PERMISSION, sessionPermissions);

    const [globalImage, announcementWeb] = await Promise.all([getGlobalImage(), getWebAnnouncement()]);
    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/users/detail", {
        pageTitle: `Dashboard - ${user.username}`,
        config,
        req,
        features,
        user: { ...user, maskedEmail: user.maskedEmail ?? maskEmail(user.email) },
        canViewUserTickets: canViewUserTickets(req.session.user),
        userTickets: await getStaffUserTickets(userId, req.session.user),
        canRevealEmail,
        canManage,
        hasAuthenticatorApp: Boolean(
          await getTwoFactor(userId).catch((error) => console.error("[dashboard/users] two-step lookup failed:", error))
        ),
        globalImage,
        announcementWeb,
      })
    );
    return;
  });

  // =========================================================================
  // POST /dashboard/users/:userId/reveal-email — audited email reveal
  // =========================================================================
  app.post("/dashboard/users/:userId/reveal-email", async function (req, res) {
    if (!await hasPermission(EMAIL_PERMISSION, req, res, features)) return;

    const userId = parseInt(req.params.userId, 10);
    if (!userId) return res.send({ success: false, message: "Invalid userId." });

    try {
      const data = await proxyToApi(fetch, "GET", `/admin/users/${userId}?revealEmail=true`);
      if (!data.success) return res.send(data);

      const actorId = req.session.user.userId;
      await generateLog(
        actorId,
        "USER_EMAIL_REVEALED",
        "users",
        `Revealed email for ${data.data.username} (#${userId})`
      );

      return res.send({ success: true, email: data.data.email });
    } catch (error) {
      console.error("[dashboard/users] reveal-email error:", error);
      if (!res.sent) return res.status(500).send({ success: false, message: "Failed to reveal email." });
    }
  });

  // =========================================================================
  // POST /dashboard/users/:userId/reset-password — audited recovery action
  // =========================================================================
  app.post("/dashboard/users/:userId/reset-password", async function (req, res) {
    if (!await hasPermission(MANAGE_PERMISSION, req, res, features)) return;

    const userId = parseInt(req.params.userId, 10);
    if (!userId) return res.send({ success: false, message: "Invalid userId." });

    try {
      if (!(await mayRecoverAccount(req, userId))) {
        return res.status(403).send({ success: false, message: "You cannot reset the password of an account that holds permissions you do not." });
      }
      const data = await proxyToApi(fetch, "POST", `/admin/users/${userId}/reset-password`);
      if (data.success) {
        const actorId = req.session.user.userId;
        await generateLog(
          actorId,
          "PASSWORD_RESET_TRIGGERED",
          "users",
          `Triggered password reset for user #${userId}`
        );
      }
      return res.send(data);
    } catch (error) {
      console.error("[dashboard/users] reset-password error:", error);
      if (!res.sent) return res.status(500).send({ success: false, message: "Failed to trigger password reset." });
    }
  });

  // =========================================================================
  // POST /dashboard/users/:userId/reset-two-step: audited recovery action
  // For someone who lost their phone and recovery codes. Staff then get their
  // sign-in codes by email until they set up a new app.
  // =========================================================================
  app.post("/dashboard/users/:userId/reset-two-step", async function (req, res) {
    if (!await hasPermission(MANAGE_PERMISSION, req, res, features)) return;

    const userId = parseInt(req.params.userId, 10);
    if (!userId) return res.send({ success: false, message: "Invalid userId." });

    try {
      if (!(await mayRecoverAccount(req, userId))) {
        return res.status(403).send({ success: false, message: "You cannot reset two-step sign-in for an account that holds permissions you do not." });
      }
      if (!(await disableTwoFactor(userId))) {
        return res.send({ success: false, message: "This account has no authenticator app." });
      }
      await generateLog(
        req.session.user.userId,
        "TWO_STEP_RESET",
        "users",
        `Turned off the authenticator app for user #${userId}`
      );
      return res.send({ success: true, message: "Authenticator app removed." });
    } catch (error) {
      console.error("[dashboard/users] reset-two-step error:", error);
      if (!res.sent) return res.status(500).send({ success: false, message: "Failed to reset two-step sign-in." });
    }
  });

  // =========================================================================
  // POST /dashboard/users/:userId/resend-verification — audited recovery action
  // =========================================================================
  app.post("/dashboard/users/:userId/resend-verification", async function (req, res) {
    if (!await hasPermission(MANAGE_PERMISSION, req, res, features)) return;

    const userId = parseInt(req.params.userId, 10);
    if (!userId) return res.send({ success: false, message: "Invalid userId." });

    try {
      const data = await proxyToApi(fetch, "POST", `/admin/users/${userId}/resend-verification`);
      if (data.success) {
        const actorId = req.session.user.userId;
        await generateLog(
          actorId,
          "VERIFICATION_RESENT",
          "users",
          `Resent email verification for user #${userId}`
        );
      }
      return res.send(data);
    } catch (error) {
      console.error("[dashboard/users] resend-verification error:", error);
      if (!res.sent) return res.status(500).send({ success: false, message: "Failed to resend verification." });
    }
  });

  // =========================================================================
  // POST /dashboard/users/:userId/change-email — audited recovery action
  // =========================================================================
  app.post("/dashboard/users/:userId/change-email", async function (req, res) {
    if (!await hasPermission(MANAGE_PERMISSION, req, res, features)) return;

    const userId = parseInt(req.params.userId, 10);
    if (!userId) return res.send({ success: false, message: "Invalid userId." });

    if (req.body?.confirm !== true) {
      return res.send({ success: false, message: "Email change requires explicit confirmation." });
    }

    const newEmail = (req.body?.newEmail || "").trim();
    if (!newEmail) {
      return res.send({ success: false, message: "Please provide a new email address." });
    }

    try {
      if (!(await mayRecoverAccount(req, userId))) {
        return res.status(403).send({ success: false, message: "You cannot change the email of an account that holds permissions you do not." });
      }
      // Fetch old (masked) email first for the audit trail.
      let oldMaskedEmail = "none";
      const before = await proxyToApi(fetch, "GET", `/admin/users/${userId}`);
      if (before.success) oldMaskedEmail = before.data.maskedEmail || maskEmail(before.data.email) || "none";

      const data = await proxyToApi(fetch, "POST", `/admin/users/${userId}/change-email`, { newEmail });
      if (data.success) {
        const actorId = req.session.user.userId;
        await generateLog(
          actorId,
          "EMAIL_CHANGED",
          "users",
          `Changed email for user #${userId} from ${oldMaskedEmail} to ${maskEmail(newEmail)}`
        );
      }
      return res.send(data);
    } catch (error) {
      console.error("[dashboard/users] change-email error:", error);
      if (!res.sent) return res.status(500).send({ success: false, message: "Failed to change email." });
    }
  });
}
