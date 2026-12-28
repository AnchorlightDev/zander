import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ writes: [] }));

vi.mock("../../api/common.js", () => ({
  isFeatureEnabled: () => true,
  required: (body, key) => body?.[key],
  optional: (body, key) => body?.[key] ?? null,
  generateLog: async () => {},
}));

const { default: applicationApiRoute } = await import("../../api/routes/application.js");

const routes = {};
const app = { get: () => {}, post: (p, h) => { routes[p] = h; } };
const db = {
  query(sql, params, cb) {
    if (/INSERT INTO applications|UPDATE\s+applications/.test(sql)) state.writes.push(params);
    return cb(null, []);
  },
};
const lang = { applications: { applicationCreated: "created", applicationEdited: "edited" }, api: {} };
applicationApiRoute(app, {}, db, { applications: true }, lang);

const body = (requirementsMarkdown) => ({
  actioningUser: 1,
  applicationId: 3,
  displayName: "Builder",
  description: "Build things",
  displayIcon: "fa-hammer",
  requirementsMarkdown,
  position: 1,
  applicationStatus: 1,
  applicationType: "external",
  redirectUrl: "https://example.com/apply",
});

async function call(path, requirementsMarkdown) {
  const res = {
    sent: false,
    payload: null,
    status() { return this; },
    send(payload) { this.payload = payload; this.sent = true; return this; },
  };
  await routes[path]({ body: body(requirementsMarkdown) }, res);
  return res.payload;
}

beforeEach(() => {
  state.writes.length = 0;
});

describe.each(["/api/application/create", "/api/application/edit"])("%s requirements link", (path) => {
  it.each(["javascript:alert(1)", "data:text/markdown,<img src=x onerror=alert(1)>", "//evil.example/x.md"])(
    "refuses %s",
    async (link) => {
      const result = await call(path, link);
      expect(result.success).toBe(false);
      expect(state.writes).toHaveLength(0);
    }
  );

  it.each(["https://example.com/requirements.md", "/docs/requirements.md", ""])("accepts %j", async (link) => {
    const result = await call(path, link);
    expect(result.success).toBe(true);
    expect(state.writes).toHaveLength(1);
  });
});
