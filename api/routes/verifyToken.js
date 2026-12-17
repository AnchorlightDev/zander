import { createRequire } from "module";
import { hasPermission } from "../../lib/discord/permissions.mjs";
import { parseKey, resolveScope, verifyKeyHash } from "../../lib/apiKeys.js";
import { isCrossSiteRequest } from "../../lib/securityConfig.js";
import {
  getClientByPrefixCached,
  touchLastUsed,
} from "../../controllers/apiClientController.js";
import {
  checkClientLimit,
  failedAuthStatus,
  recordFailedAuth,
  resolveClientLimit,
} from "../../lib/apiRateLimit.mjs";
import { sendTooManyRequests, setRateLimitHeaders } from "../../lib/rateLimiter.mjs";

const require = createRequire(import.meta.url);
const lang = require("../../lang.json");

let configModule = null;
/** config.apiRateLimit, read at use time so a dashboard save applies at once. */
function apiRateLimitSettings() {
  try {
    configModule ??= require("../../lib/config/config.cjs");
    return configModule?.apiRateLimit || {};
  } catch {
    return {};
  }
}

/** Key prefix of this app's own self-call client (INTERNAL_API_KEY), never limited. */
function internalKeyPrefix() {
  return parseKey(process.env.INTERNAL_API_KEY || "")?.keyPrefix ?? null;
}

/*
    Endpoints that a logged-in dashboard user may call using their session
    cookie instead of an API client key.

    The dashboard previously shipped the app-wide API key into page source so
    the browser could call these, which handed every viewer the token guarding
    *all* /api routes.  Browsers now authenticate with their session and are
    held to the same permission node the corresponding dashboard page enforces.

    Fail-closed: anything not listed here requires a client key.  Keys are
    `METHOD /path`; the required nodes are OR-ed.  `zander.web.*` and `*` are
    honoured by hasPermission() itself.
*/
const EVENTS_WRITE = ["zander.web.events.edit", "zander.web.events.review"];
const EVENTS_REVIEW = ["zander.web.events.review"];
// Read-only access, matching the node the dashboard events pages themselves
// require (routes/dashboard/events.js).
const EVENTS_VIEW = ["zander.web.events", ...EVENTS_WRITE];

export const SESSION_ALLOWED_ROUTES = new Map([
  // Reads
  ["GET /api/events/pending-review", EVENTS_REVIEW],
  ["GET /api/events/discord/text-channels", EVENTS_WRITE],
  ["GET /api/events/discord/voice-channels", EVENTS_WRITE],
  ["GET /api/events/users/search", EVENTS_WRITE],
  ["GET /api/server/get", [...EVENTS_WRITE, "zander.web.server"]],
  ["GET /api/events/calendar", EVENTS_VIEW],

  /*
      Event lifecycle.

      Every entry below is reached from the dashboard by a fetch() whose URL is
      built from a variable rather than written inline — `apiEndpoint` in
      events-editor.ejs, `endpoint` in events-template-editor.ejs, and the
      eventAction() helper in events-view.ejs.  That is why they were missed
      when the shared API key was retired and the literal fetch URLs were swept
      into this map: a grep for "/api/..." in the views does not find them.
      Creating, editing and cancelling events all 401'd as a result.

      These entries only require a session; each handler then checks editor
      or reviewer rights itself (isEditor / isReviewer in api/routes/events.js).
  */
  ["POST /api/events/create", EVENTS_WRITE],
  ["POST /api/events/update", EVENTS_WRITE],
  ["POST /api/events/update-published", EVENTS_WRITE],
  ["POST /api/events/cancel", EVENTS_WRITE],
  ["POST /api/events/revert-to-draft", EVENTS_REVIEW],
  ["POST /api/events/submit-review", EVENTS_WRITE],
  ["POST /api/events/publish", EVENTS_REVIEW],
  ["POST /api/events/actions/update", EVENTS_WRITE],
  ["POST /api/events/announcements/update", EVENTS_WRITE],
  ["POST /api/events/delete", EVENTS_WRITE],
  ["POST /api/events/duplicate", EVENTS_WRITE],
  ["POST /api/events/resync-discord", EVENTS_WRITE],
  ["POST /api/events/approve", EVENTS_REVIEW],
  ["POST /api/events/reject", EVENTS_REVIEW],

  // Templates
  ["POST /api/events/templates/create", EVENTS_WRITE],
  ["POST /api/events/templates/update", EVENTS_WRITE],
  ["POST /api/events/templates/delete", EVENTS_WRITE],
  ["POST /api/events/templates/generate-draft", EVENTS_WRITE],
  ["POST /api/events/templates/announcements/update", EVENTS_WRITE],

  // Default announcements apply to every new event, so only reviewers edit them
  ["GET /api/events/default-announcements/get", EVENTS_WRITE],
  ["POST /api/events/default-announcements/update", EVENTS_REVIEW],
  ["POST /api/events/default-announcements/apply", EVENTS_REVIEW],
]);

/**
 * Client address for audit lines. req.ip already reflects the trusted proxy
 * hop count configured in app.js; reading X-Forwarded-For directly would let
 * a caller forge the address recorded against their key.
 */
function clientIp(req) {
  return req.ip || "unknown";
}

/**
 * Audit an auth failure.  Logs the key prefix — the non-secret lookup handle —
 * never the presented key itself.
 */
function logDenial(reason, { req, keyPrefix, scope }) {
  console.warn(
    `[apiAuth] ${reason}` +
      ` path=${req.method} ${String(req.url).split("?")[0]}` +
      ` prefix=${keyPrefix ?? "none"}` +
      (scope ? ` scope=${scope}` : "") +
      ` ip=${clientIp(req)}`
  );
}

/**
 * A 401 for a bad, unknown, revoked or malformed key: counts toward the
 * per-IP failed-auth limit, and logs once when the IP reaches it.
 */
function denyBadKey(req, res, reason, keyPrefix) {
  const ip = clientIp(req);
  const failure = recordFailedAuth(ip);
  if (failure.justThrottled) {
    console.warn(`[apiRateLimit] ip=${ip} reached the failed API key limit; refusing its API requests for the rest of the minute`);
  }
  logDenial(reason, { req, keyPrefix });
  return deny(res, 401, lang.api.invalidToken);
}

function deny(res, status, message) {
  // 401 for bad or missing credentials, 403 for scope denial.  The body keeps
  // the { success, message } shape so existing callers still parse it — the
  // previous implementation returned 200 OK on failure.
  return res.status(status).send({ success: false, message });
}

export default async function verifyToken(req, res) {
  const token = req.headers["x-access-token"];
  const path = String(req.url).split("?")[0];

  // ── No token: fall back to a dashboard session ───────────────────────────
  if (!token) {
    const user = req.session?.user;

    if (user) {
      const routeKey = `${req.method} ${path}`;
      const requiredNodes = SESSION_ALLOWED_ROUTES.get(routeKey);

      if (requiredNodes) {
        // A session cookie is sent by the browser automatically; make sure the
        // page that triggered this write is one of ours.
        if (req.method !== "GET" && isCrossSiteRequest(req, process.env.siteAddress)) {
          logDenial("cross-site session request", { req });
          return deny(res, 403, "Cross-site request rejected.");
        }
        const permissions = Array.isArray(user.permissions) ? user.permissions : [];
        if (requiredNodes.some((node) => hasPermission(permissions, node))) return;

        logDenial("session lacks permission", { req });
        return deny(res, 403, "You do not have permission to perform this action.");
      }
    }

    // Say whether a session cookie arrived at all: "cookie sent, no user" means
    // the session lookup came back empty (e.g. the store's read timeout under
    // database latency), not that the browser failed to send it.
    logDenial(req.cookies?.sessionId ? "no token (session cookie sent but no logged-in user)" : "no token (no session cookie)", { req });
    return deny(res, 401, lang.api.noToken);
  }

  // ── Failed-auth throttle (before any database lookup) ───────────────────
  // An IP that keeps presenting bad keys is refused cheaply, without a lookup
  // or a log line per attempt (it was logged once when it hit the limit).
  const failed = failedAuthStatus(clientIp(req));
  if (failed.throttled) {
    return sendTooManyRequests(res, failed, "Too many failed API key attempts. Try again later.");
  }

  // ── Per-client key ───────────────────────────────────────────────────────
  const parsed = parseKey(token);

  if (parsed) {
    let client;
    try {
      client = await getClientByPrefixCached(parsed.keyPrefix);
    } catch (error) {
      console.error("[apiAuth] client lookup failed:", error?.message ?? error);
      return deny(res, 503, lang.api.databaseError);
    }

    if (!client) {
      return denyBadKey(req, res, "unknown key prefix", parsed.keyPrefix);
    }

    if (!verifyKeyHash(token, client.keyHash)) {
      return denyBadKey(req, res, "key hash mismatch", parsed.keyPrefix);
    }

    if (client.isRevoked) {
      return denyBadKey(req, res, "revoked key", parsed.keyPrefix);
    }

    const scope = resolveScope(path);

    // An unmapped path fails closed: a new route is unreachable until it is
    // given a scope, rather than silently accepting every key.
    if (!scope) {
      logDenial("no scope mapped for path", { req, keyPrefix: parsed.keyPrefix });
      return deny(res, 403, "This endpoint is not available to API clients.");
    }

    if (!client.scopes.includes(scope)) {
      logDenial("scope not granted", { req, keyPrefix: parsed.keyPrefix, scope });
      return deny(res, 403, `This API client is not scoped for "${scope}".`);
    }

    // ── Per-client request limit ──────────────────────────────────────────
    const settings = apiRateLimitSettings();
    const limit = resolveClientLimit(client, settings, internalKeyPrefix());
    const verdict = checkClientLimit(client.clientId, limit, settings.enforce === true);
    if (verdict.action !== "allow" && verdict.firstOver) {
      console.warn(
        `[apiRateLimit] client=${client.name} prefix=${parsed.keyPrefix} passed ${verdict.limit} requests/minute` +
          (verdict.action === "reject" ? "; refusing until the minute resets" : " (observe mode, still served)")
      );
    }
    if (verdict.action === "reject") {
      return sendTooManyRequests(res, verdict, "This API client is over its request limit. Try again shortly.");
    }
    if (verdict.limit !== null) setRateLimitHeaders(res, verdict);

    req.apiClient = {
      clientId: client.clientId,
      name: client.name,
      scopes: client.scopes,
    };

    // Fire-and-forget and internally throttled; never awaited on the hot path.
    touchLastUsed(client.clientId, clientIp(req));
    return;
  }

  // Anything that is not a well-formed per-client key is rejected outright.
  // The old app-wide shared key is gone; there is no fallback.
  return denyBadKey(req, res, "invalid token");
}
