import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ inserts: [] }));

vi.mock("../../api/common.js", () => ({
  isFeatureEnabled: () => true,
  required: (body, key) => body?.[key],
  optional: (body, key) => body?.[key] ?? null,
  setBannerCookie: () => {},
}));
vi.mock("../../lib/discord/webhooks.mjs", () => ({ sendWebhookMessage: async () => true }));

const { default: reportApiRoute } = await import("../../api/routes/report.js");

const routes = {};
const app = { get: () => {}, post: (p, h) => { routes[p] = h; } };
// Behaves like reports.reportedUser VARCHAR(30) in strict mode.
const db = {
  query(sql, params, cb) {
    if (/INSERT INTO\s+reports/.test(sql)) {
      if (String(params[1]).length > 30) return cb(new Error("Data too long for column 'reportedUser'"));
      state.inserts.push(params);
    }
    return cb(null, []);
  },
};
const config = { discord: { webhooks: { staffChannel: "https://discord.com/api/webhooks/1/x" } } };
reportApiRoute(app, config, db, { report: true }, { api: {} });

async function create(body) {
  const res = {
    sent: false,
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    send(payload) { this.payload = payload; this.sent = true; return this; },
  };
  await routes["/api/report/create"]({ body }, res);
  return res;
}

beforeEach(() => {
  state.inserts.length = 0;
});

describe("POST /api/report/create with a long Discord username", () => {
  const base = { reporterUser: "Reporter", reportReason: "Spam", reportPlatform: "DISCORD" };

  it("explains that a 31 character name is too long instead of failing", async () => {
    const res = await create({ ...base, reportedUser: "d".repeat(31) });
    expect(res.statusCode).toBe(400);
    expect(res.payload.success).toBe(false);
    expect(res.payload.message).toBe("That username is too long.");
    expect(state.inserts).toHaveLength(0);
  });

  it("still files a report on a 30 character name", async () => {
    const res = await create({ ...base, reportedUser: "d".repeat(30) });
    expect(res.payload.success).toBe(true);
    expect(state.inserts).toHaveLength(1);
    expect(state.inserts[0][1]).toBe("d".repeat(30));
  });
});
