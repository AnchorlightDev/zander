import { describe, it, expect, vi } from "vitest";
import {
  checkClientLimit,
  DEFAULT_PER_MINUTE,
  FAILED_AUTH_MAX,
  failedAuthStatus,
  parseRateLimitInput,
  recordFailedAuth,
  resolveClientLimit,
  WINDOW_MS,
} from "../../lib/apiRateLimit.mjs";
import { checkRateLimit, hitBucket, peekBucket, setRateLimitHeaders } from "../../lib/rateLimiter.mjs";

// The store is module-level; every test uses its own identifiers.
let n = 0;
const uniq = (p) => `${p}-${++n}-${Math.random().toString(36).slice(2, 8)}`;

function makeRes() {
  return {
    statusCode: null,
    payload: null,
    headers: {},
    header(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(body) {
      this.payload = body;
      return this;
    },
  };
}

describe("limiter helpers", () => {
  it("peekBucket reads without counting and hitBucket counts", () => {
    const key = uniq("peek");
    expect(peekBucket(key)).toBeNull();
    hitBucket(key, 60_000);
    hitBucket(key, 60_000);
    expect(peekBucket(key).count).toBe(2);
    expect(peekBucket(key).count).toBe(2);
  });

  it("starts a new window after the old one ends", () => {
    const key = uniq("window");
    const t0 = 1_000_000;
    hitBucket(key, 1_000, t0);
    expect(peekBucket(key, t0 + 1_001)).toBeNull();
    expect(hitBucket(key, 1_000, t0 + 1_001).count).toBe(1);
  });

  it("sets RateLimit headers, and Retry-After only when limited", () => {
    const res = makeRes();
    setRateLimitHeaders(res, { limit: 10, count: 4, resetAt: 31_000 }, 1_000);
    expect(res.headers).toEqual({ "RateLimit-Limit": "10", "RateLimit-Remaining": "6", "RateLimit-Reset": "30" });

    const limited = makeRes();
    setRateLimitHeaders(limited, { limit: 10, count: 11, resetAt: 1_400, limited: true }, 1_000);
    expect(limited.headers["RateLimit-Remaining"]).toBe("0");
    // Never 0: Retry-After must be at least one second.
    expect(limited.headers["Retry-After"]).toBe("1");
  });

  it("checkRateLimit sends Retry-After on its 429", () => {
    const req = { ip: uniq("ip"), method: "POST", url: "/x", headers: {} };
    expect(checkRateLimit(req, makeRes(), { windowMs: 60_000, max: 1 })).toBe(true);
    const res = makeRes();
    expect(checkRateLimit(req, res, { windowMs: 60_000, max: 1 })).toBe(false);
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers["Retry-After"])).toBeGreaterThan(0);
  });
});

describe("failed API key attempts", () => {
  it("throttles an IP after the limit and logs once, at the limit", () => {
    const ip = uniq("10.1");
    const now = 5_000_000;
    let justThrottled = 0;
    for (let i = 0; i < FAILED_AUTH_MAX; i++) {
      expect(failedAuthStatus(ip, now).throttled).toBe(false);
      if (recordFailedAuth(ip, now).justThrottled) justThrottled++;
    }
    expect(justThrottled).toBe(1);
    expect(failedAuthStatus(ip, now).throttled).toBe(true);
    // Further failures past the limit do not trigger another log.
    expect(recordFailedAuth(ip, now).justThrottled).toBe(false);
  });

  it("forgives the IP when the minute resets", () => {
    const ip = uniq("10.2");
    const now = 6_000_000;
    for (let i = 0; i < FAILED_AUTH_MAX; i++) recordFailedAuth(ip, now);
    expect(failedAuthStatus(ip, now).throttled).toBe(true);
    expect(failedAuthStatus(ip, now + WINDOW_MS + 1).throttled).toBe(false);
  });

  it("keeps each IP separate", () => {
    const a = uniq("10.3");
    const b = uniq("10.4");
    for (let i = 0; i < FAILED_AUTH_MAX; i++) recordFailedAuth(a);
    expect(failedAuthStatus(a).throttled).toBe(true);
    expect(failedAuthStatus(b).throttled).toBe(false);
  });
});

describe("resolveClientLimit", () => {
  const settings = { perMinute: 500 };

  it("uses the client's own limit, with 0 meaning unlimited", () => {
    expect(resolveClientLimit({ keyPrefix: "a", rateLimitPerMinute: 50 }, settings, null)).toBe(50);
    expect(resolveClientLimit({ keyPrefix: "a", rateLimitPerMinute: 0 }, settings, null)).toBeNull();
  });

  it("falls back to the site default, then the built-in default", () => {
    expect(resolveClientLimit({ keyPrefix: "a", rateLimitPerMinute: null }, settings, null)).toBe(500);
    expect(resolveClientLimit({ keyPrefix: "a" }, {}, null)).toBe(DEFAULT_PER_MINUTE);
    expect(resolveClientLimit({ keyPrefix: "a" }, { perMinute: 0 }, null)).toBeNull();
    expect(resolveClientLimit({ keyPrefix: "a" }, { perMinute: "junk" }, null)).toBe(DEFAULT_PER_MINUTE);
  });

  it("never limits this app's own self-call client", () => {
    expect(resolveClientLimit({ keyPrefix: "internal1", rateLimitPerMinute: 5 }, settings, "internal1")).toBeNull();
  });
});

describe("checkClientLimit", () => {
  it("observe mode serves over-limit requests and flags the first one for logging", () => {
    const id = uniq("client");
    const now = 7_000_000;
    expect(checkClientLimit(id, 2, false, now).action).toBe("allow");
    expect(checkClientLimit(id, 2, false, now).action).toBe("allow");
    const third = checkClientLimit(id, 2, false, now);
    expect(third).toMatchObject({ action: "log", firstOver: true, count: 3, limit: 2 });
    expect(checkClientLimit(id, 2, false, now)).toMatchObject({ action: "log", firstOver: false });
  });

  it("enforce mode rejects over-limit requests until the window resets", () => {
    const id = uniq("client");
    const now = 8_000_000;
    checkClientLimit(id, 1, true, now);
    expect(checkClientLimit(id, 1, true, now).action).toBe("reject");
    expect(checkClientLimit(id, 1, true, now + WINDOW_MS + 1).action).toBe("allow");
  });

  it("unlimited clients are never counted", () => {
    const id = uniq("client");
    for (let i = 0; i < 5; i++) expect(checkClientLimit(id, null, true).action).toBe("allow");
    expect(peekBucket(`apiclient:${id}`)).toBeNull();
  });
});

describe("parseRateLimitInput", () => {
  it("blank is the default, digits are a limit, 0 is unlimited", () => {
    expect(parseRateLimitInput("")).toBeNull();
    expect(parseRateLimitInput("  ")).toBeNull();
    expect(parseRateLimitInput(undefined)).toBeNull();
    expect(parseRateLimitInput("0")).toBe(0);
    expect(parseRateLimitInput(" 250 ")).toBe(250);
  });

  it("rejects anything else", () => {
    for (const bad of ["-1", "1.5", "abc", "100001", "1e3"]) {
      expect(parseRateLimitInput(bad), bad).toBeUndefined();
    }
  });
});
