/**
 * Rate limits for the token-authenticated /api/* surface.
 *
 * Two independent limits, both on the shared in-memory store in
 * lib/rateLimiter.mjs:
 *
 * 1. Failed authentication, per IP. Every 401 for a bad, unknown, revoked or
 *    malformed key counts. Past FAILED_AUTH_MAX in a minute the IP gets 429
 *    before any database lookup, so guessing keys or flooding the auth log is
 *    cheap to refuse. Successful requests never count.
 *
 * 2. Requests per API client, per minute, across all of /api/*. The limit is
 *    the client's own rateLimitPerMinute (0 = unlimited) or the site default
 *    apiRateLimit.perMinute. With apiRateLimit.enforce off (the default) an
 *    over-limit client is logged once per window and still served, so real
 *    traffic can be watched before anything is refused.
 *
 * No database import, so it is unit-testable.
 */

import { hitBucket, peekBucket } from "./rateLimiter.mjs";

export const WINDOW_MS = 60_000;
export const FAILED_AUTH_MAX = 20;
export const DEFAULT_PER_MINUTE = 1200;
export const MAX_PER_MINUTE = 100_000;

const failedAuthKey = (ip) => `apiauth-fail:${ip || "unknown"}`;
const clientKey = (clientId) => `apiclient:${clientId}`;

/**
 * Parse a limit typed on /dashboard/apikeys: blank = null (site default),
 * otherwise a whole number 0..MAX_PER_MINUTE (0 = unlimited). Returns
 * undefined for anything else.
 */
export function parseRateLimitInput(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (text === "") return null;
  if (!/^\d+$/.test(text)) return undefined;
  const value = Number(text);
  return value <= MAX_PER_MINUTE ? value : undefined;
}

// ── Failed authentication ──────────────────────────────────────────────────

/**
 * Whether this IP is over the failed-auth limit. Does not count a hit.
 *
 * @returns {{ throttled: boolean, count: number, resetAt: number, limit: number }}
 */
export function failedAuthStatus(ip, now = Date.now()) {
  const bucket = peekBucket(failedAuthKey(ip), now);
  return {
    throttled: Boolean(bucket) && bucket.count >= FAILED_AUTH_MAX,
    count: bucket?.count ?? 0,
    resetAt: bucket?.resetAt ?? now + WINDOW_MS,
    limit: FAILED_AUTH_MAX,
  };
}

/**
 * Count one failed authentication for an IP.
 *
 * @returns {{ count: number, resetAt: number, justThrottled: boolean }}
 *   justThrottled is true on the attempt that reaches the limit, so the
 *   caller can log once per window instead of once per request.
 */
export function recordFailedAuth(ip, now = Date.now()) {
  const bucket = hitBucket(failedAuthKey(ip), WINDOW_MS, now);
  return { count: bucket.count, resetAt: bucket.resetAt, justThrottled: bucket.count === FAILED_AUTH_MAX };
}

// ── Per-client limit ───────────────────────────────────────────────────────

/**
 * The per-minute limit for a client, or null for unlimited.
 *
 * @param {{ keyPrefix?: string, rateLimitPerMinute?: number | null }} client
 * @param {{ perMinute?: unknown } | undefined} settings - config.apiRateLimit
 * @param {string | null} internalKeyPrefix - this app's own self-call client
 */
export function resolveClientLimit(client, settings, internalKeyPrefix) {
  // This app calling itself (internal redirects, forum reports) must never be
  // throttled by its own limiter.
  if (internalKeyPrefix && client?.keyPrefix === internalKeyPrefix) return null;

  const own = client?.rateLimitPerMinute;
  if (own !== null && own !== undefined && Number.isInteger(own) && own >= 0) {
    return own === 0 ? null : own;
  }

  const fallback = Number(settings?.perMinute ?? DEFAULT_PER_MINUTE);
  if (!Number.isFinite(fallback) || fallback < 0) return DEFAULT_PER_MINUTE;
  return fallback === 0 ? null : Math.floor(fallback);
}

/**
 * Count one request for a client and decide what to do with it.
 *
 * @param {number | string} clientId
 * @param {number | null} limit - from resolveClientLimit; null = unlimited
 * @param {boolean} enforce - config.apiRateLimit.enforce
 * @returns {{ action: "allow" | "log" | "reject", count: number, limit: number | null,
 *             resetAt: number, firstOver: boolean }}
 *   action "log" means over the limit in observe mode: serve it, but the
 *   caller logs when firstOver is true (once per window).
 */
export function checkClientLimit(clientId, limit, enforce, now = Date.now()) {
  if (limit === null) {
    return { action: "allow", count: 0, limit: null, resetAt: now + WINDOW_MS, firstOver: false };
  }
  const bucket = hitBucket(clientKey(clientId), WINDOW_MS, now);
  const over = bucket.count > limit;
  return {
    action: over ? (enforce ? "reject" : "log") : "allow",
    count: bucket.count,
    limit,
    resetAt: bucket.resetAt,
    firstOver: bucket.count === limit + 1,
  };
}
