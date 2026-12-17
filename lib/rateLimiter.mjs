/**
 * Simple in-memory rate limiter for Fastify route handlers.
 * Tracks request counts per IP + route key within a fixed window.
 *
 * The store is per process: counts reset on deploy and are not shared between
 * instances. That is fine while the app runs as one instance; scaling out
 * would need a shared store (for example Redis).
 */

const store = new Map();

// Hard cap so a client rotating identities cannot grow the map without bound
// inside one window. Oldest buckets go first; they are the most likely to be
// stale anyway.
const MAX_BUCKETS = 50_000;

// Periodically clear expired buckets to prevent memory growth
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store.entries()) {
    if (now > entry.resetAt) {
      store.delete(key);
    }
  }
}, 60_000).unref?.();

/**
 * Counts one hit against an arbitrary bucket key and returns the bucket.
 * A missing or expired bucket starts a new window.
 *
 * @param {string} key
 * @param {number} windowMs
 * @param {number} [now]
 * @returns {{ count: number, resetAt: number }}
 */
export function hitBucket(key, windowMs, now = Date.now()) {
  let bucket = store.get(key);
  if (!bucket || now > bucket.resetAt) {
    if (!bucket && store.size >= MAX_BUCKETS) {
      store.delete(store.keys().next().value);
    }
    bucket = { count: 0, resetAt: now + windowMs };
    store.set(key, bucket);
  }
  bucket.count++;
  return bucket;
}

/**
 * Reads a bucket without counting a hit. Returns null when there is no live
 * bucket (never hit, or its window has ended).
 *
 * @param {string} key
 * @param {number} [now]
 * @returns {{ count: number, resetAt: number } | null}
 */
export function peekBucket(key, now = Date.now()) {
  const bucket = store.get(key);
  if (!bucket || now > bucket.resetAt) return null;
  return bucket;
}

/** Seconds until a window resets, at least 1 (Retry-After must be positive). */
export function secondsUntil(resetAt, now = Date.now()) {
  return Math.max(1, Math.ceil((resetAt - now) / 1000));
}

/**
 * Sets the standard rate limit headers (and Retry-After when limited).
 * Tolerates reply objects without header() (unit-test doubles).
 *
 * @param {object} res - Fastify reply
 * @param {{ limit: number, count: number, resetAt: number, limited?: boolean }} info
 */
export function setRateLimitHeaders(res, { limit, count, resetAt, limited = false }, now = Date.now()) {
  if (typeof res?.header !== "function") return;
  const reset = secondsUntil(resetAt, now);
  res.header("RateLimit-Limit", String(limit));
  res.header("RateLimit-Remaining", String(Math.max(0, limit - count)));
  res.header("RateLimit-Reset", String(reset));
  if (limited) res.header("Retry-After", String(reset));
}

/**
 * Sends the standard 429 body with its headers.
 *
 * @param {object} res - Fastify reply
 * @param {{ limit: number, count: number, resetAt: number }} info
 */
export function sendTooManyRequests(res, info, message = "Too many requests. Please try again later.") {
  setRateLimitHeaders(res, { ...info, limited: true });
  return res.status(429).send({ success: false, message });
}

/**
 * Check whether the incoming request should be rate-limited.
 *
 * @param {object} req - Fastify request object
 * @param {object} res - Fastify reply object
 * @param {object} options
 * @param {number} options.windowMs - Time window in milliseconds (default 15 min)
 * @param {number} options.max      - Maximum requests per window per IP (default 10)
 * @param {string} [options.key]    - Bucket on this identity instead of req.ip. For
 *                                    server-to-server routes (game proxy, internal
 *                                    self-calls) every end user shares the caller's
 *                                    IP, so the caller passes the player/user the
 *                                    request is about.
 * @returns {boolean} true if the request is allowed; false if it was rate-limited
 *                    (a 429 response is sent automatically when false is returned)
 */
export function checkRateLimit(req, res, { windowMs = 15 * 60 * 1000, max = 10, key: identity } = {}) {
  // req.ip is already the client address as seen by the trusted proxy (see
  // trustProxy in app.js). Reading X-Forwarded-For here would take whatever
  // the client wrote into that header and hand out a fresh bucket per
  // request.
  const ip =
    identity !== undefined && identity !== null && identity !== ""
      ? `id:${String(identity).toLowerCase()}`
      : req.ip || "unknown";

  // req.routerPath was removed in Fastify 5; routeOptions.url is the
  // replacement.  Falling back to req.url keeps per-path bucketing if
  // neither is populated (e.g. 404s handled outside the router).
  const routeKey = `${req.method}:${req.routeOptions?.url || req.url}`;
  const bucket = hitBucket(`${routeKey}:${ip}`, windowMs);
  const info = { limit: max, count: bucket.count, resetAt: bucket.resetAt };

  if (bucket.count > max) {
    sendTooManyRequests(res, info);
    return false;
  }

  setRateLimitHeaders(res, info);
  return true;
}
