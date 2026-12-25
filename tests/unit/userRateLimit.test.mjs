import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setBannerCookie = vi.fn();
vi.mock("../../api/common.js", () => ({ setBannerCookie: (...args) => setBannerCookie(...args) }));
const { allowUserAction, USER_LIMITS } = await import("../../lib/userRateLimit.mjs");

let nextUser = 1;
const request = (userId, ip = "1.1.1.1") => ({ ip, session: { user: { userId } } });
function response() {
  const res = { headers: {}, redirect: vi.fn(), send: vi.fn((body) => { res.body = body; return res; }) };
  res.status = (code) => { res.code = code; return res; };
  res.header = (name, value) => { res.headers[name] = value; };
  return res;
}
/** Use up a limit, returning a request for the same person. */
function useUp(action) {
  const req = request(nextUser++);
  for (let i = 0; i < USER_LIMITS[action].max; i++) expect(allowUserAction(req, response(), action, "/x")).toBe(true);
  return req;
}

beforeEach(() => { vi.useFakeTimers(); setBannerCookie.mockReset(); });
afterEach(() => vi.useRealTimers());

describe("allowUserAction", () => {
  it("sends a page request back with a banner once over the limit", () => {
    const req = useUp("forumReply");
    const res = response();
    expect(allowUserAction(req, res, "forumReply", "/forums/1")).toBe(false);
    expect(res.redirect).toHaveBeenCalledWith("/forums/1");
    expect(setBannerCookie).toHaveBeenCalledWith("warning", expect.stringContaining("in 1 minute."), res);
  });

  it("answers a JSON route with 429 and a message", () => {
    const req = useUp("forumReact");
    const res = response();
    expect(allowUserAction(req, res, "forumReact")).toBe(false);
    expect(res.code).toBe(429);
    expect(res.body).toMatchObject({ success: false, message: expect.stringContaining("too often") });
    expect(res.headers["Retry-After"]).toBe("60");
  });

  it("counts each person and each action separately", () => {
    const req = useUp("eventRsvp");
    expect(allowUserAction(request(nextUser++), response(), "eventRsvp", "/x")).toBe(true);
    expect(allowUserAction(req, response(), "checkout", "/x")).toBe(true);
    // Changing address does not get round it.
    expect(allowUserAction(request(req.session.user.userId, "2.2.2.2"), response(), "eventRsvp", "/x")).toBe(false);
  });

  it("allows it again once the time is up", () => {
    const req = useUp("forumThread");
    vi.advanceTimersByTime(USER_LIMITS.forumThread.windowMs + 1);
    expect(allowUserAction(req, response(), "forumThread", "/x")).toBe(true);
  });
});
