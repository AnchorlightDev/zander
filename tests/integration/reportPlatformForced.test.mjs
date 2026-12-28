import { describe, it, expect, vi } from "vitest";

const post = vi.hoisted(() => vi.fn());
vi.mock("../../api/common.js", () => ({ postAPIRequest: (...a) => post(...a) }));

const { default: reportRedirectRoute } = await import("../../api/internal_redirect/report.js");

const routes = {};
reportRedirectRoute({ post: (p, h) => { routes[p] = h; } }, {}, {}, {});

describe("website report form", () => {
  it("always files the report as a website report, whatever the browser sent", async () => {
    const req = { session: { user: { username: "Reporter" } }, body: { reportedUser: "x", reportPlatform: "DISCORD", reporterUser: "Someone" } };
    await routes["/redirect/report/create"](req, { sent: true, redirect: vi.fn() });
    const sent = post.mock.calls[0][1];
    expect(sent.reportPlatform).toBe("WEB");
    expect(sent.reporterUser).toBe("Reporter");
  });
});
