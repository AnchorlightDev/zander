/**
 * lib/sessionPermissionRefresh.mjs
 *
 * Keeps a logged-in session in step with the account behind it: re-reads the
 * LuckPerms permissions and ends the session when the account was disabled.
 *
 * The same check lives in routes/dashboard/index.js, but that hook only covers
 * the site pages. The JSON API (/api/*), the /redirect/* form handlers and the
 * upload routes are registered outside it, so a demoted or disabled account
 * kept its old access there until the cookie ran out. app.js registers
 * sessionPermissionHook for every route.
 */
import { createRequire } from "module";
import { getUserPermissions, UserGetter } from "../controllers/userController.js";
import { webLoginBlockReason } from "../controllers/userAccountState.js";
import { isSessionPermissionsInvalidated } from "../controllers/rankSyncController.js";
import { hasStaffFlag } from "./permissions/staffFlag.mjs";
import { staffNeedSecondStep } from "./twoFactor.mjs";

const require = createRequire(import.meta.url);
const features = require("./config/features.cjs");

const PERMISSION_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const PERMISSION_REFRESH_DEADLINE_MS = 2500;
// After LuckPerms could not be read, wait this long before asking again, so
// an outage does not add a lookup to every request.
const FAILED_LOOKUP_RETRY_MS = 60 * 1000;

// A refresh that missed its deadline keeps running here, and the next request
// from the same person picks up the result.
const pendingRefreshes = new Map(); // userId -> { promise, result }
const failedLookups = new Map(); // userId -> time of the last failed lookup

function endSession(req) {
  delete req.session.user;
  req.session.authenticated = false;
}

/** Fresh permissions, or null when they are not ready within the deadline. */
async function refreshWithinDeadline(user) {
  const key = user.userId;
  let entry = pendingRefreshes.get(key);
  if (entry?.result) {
    pendingRefreshes.delete(key);
    return entry.result;
  }
  if (!entry) {
    entry = {};
    entry.promise = getUserPermissions({ userId: user.userId, username: user.username, uuid: user.uuid })
      .then((permissions) => { entry.result = permissions; return permissions; })
      .catch((error) => {
        pendingRefreshes.delete(key);
        console.error("[PERMISSIONS] Background permission refresh failed:", error.message);
        return null;
      });
    pendingRefreshes.set(key, entry);
  }

  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve(null), PERMISSION_REFRESH_DEADLINE_MS); });
  const permissions = await Promise.race([entry.promise, deadline]);
  clearTimeout(timer);
  if (permissions) {
    pendingRefreshes.delete(key);
    return permissions;
  }
  return null;
}

/**
 * Bring req.session.user up to date when its permissions are older than the
 * refresh interval or a rank change has been recorded since they were loaded.
 */
export async function refreshSessionPermissions(req) {
  const user = req.session?.user;
  if (!user?.userId) return;

  const lastRefreshedAt = Number(user.permissionsRefreshedAt || 0);
  const isStale = !lastRefreshedAt
    || (Date.now() - lastRefreshedAt) > PERMISSION_REFRESH_INTERVAL_MS
    || isSessionPermissionsInvalidated(user.uuid, lastRefreshedAt);
  if (!isStale) return;

  const failedAt = failedLookups.get(user.userId);
  if (failedAt && Date.now() - failedAt < FAILED_LOOKUP_RETRY_MS) return;

  // Disabling an account must also end sessions that already exist.
  const account = await new UserGetter().byUserId(user.userId);
  if (webLoginBlockReason(account)) {
    endSession(req);
    return;
  }

  const refreshedPermissions = await refreshWithinDeadline(user);
  if (!refreshedPermissions) return; // still loading: keep the current permissions

  // LuckPerms could not be read in full, so this list may be missing nodes or
  // the denials that remove them. Keep what the session has and ask again soon.
  if (refreshedPermissions.lookupFailed) {
    failedLookups.set(user.userId, Date.now());
    return;
  }
  failedLookups.delete(user.userId);

  // Signed in as a player with only a password, and has since become staff:
  // end the session, so staff access always follows a second step.
  if (user.withoutSecondStep && staffNeedSecondStep(refreshedPermissions, features)) {
    endSession(req);
    return;
  }

  user.permissions = refreshedPermissions;
  user.ranks = (refreshedPermissions.userRanks || []).map((rankSlug) => ({ rankSlug }));
  user.isStaff = hasStaffFlag(refreshedPermissions);
  user.permissionsRefreshedAt = Date.now();
}

/**
 * Fastify hook (preValidation or preHandler) around refreshSessionPermissions.
 * Only browser sessions are refreshed: an MCP tool call swaps in a plain
 * `{ user }` object (lib/mcp/principal.mjs) that has no session id and keeps
 * its own permissions.
 */
export async function sessionPermissionHook(req) {
  if (!req.session?.sessionId || !req.session.user) return;
  try {
    await refreshSessionPermissions(req);
  } catch (error) {
    // Keep serving with the cached permissions rather than failing the request.
    console.error("[PERMISSIONS] Failed to refresh session permissions:", error);
  }
}

/** For tests: forget in-flight refreshes and failed lookups. */
export function resetSessionPermissionRefresh() {
  pendingRefreshes.clear();
  failedLookups.clear();
}
