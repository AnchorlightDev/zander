import { describe, it, expect, vi } from "vitest";

const c = vi.hoisted(() => ({ user: null }));
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class { async byDiscordId() { return c.user; } },
}));
vi.mock("../../controllers/databaseController.js", () => ({ default: {}, luckpermsDb: {} }));
vi.mock("../../lib/permissions/effectiveGroups.mjs", () => ({
  getEffectiveGroups: async () => ["moderator"],
  isStaff: () => true,
}));
vi.mock("../../lib/oidc/accounts.mjs", () => ({ staffGroups: async () => ["moderator"] }));
vi.mock("../../lib/oidc/staffGroups.mjs", () => ({
  cleanStaffGroups: vi.fn(), describeStaffGroups: vi.fn(), setManagedStaffGroups: vi.fn(),
}));
vi.mock("../../lib/avatarHelpers.js", () => ({ resolveAvatarUrl: vi.fn() }));

const { default: compassApiRoute } = await import("../../api/routes/compass.js");

const routes = {};
const register = (method) => (path, ...rest) => { routes[`${method} ${path}`] = rest.at(-1); };
compassApiRoute({ get: register("GET"), post: register("POST"), put: register("PUT"), patch: register("PATCH"), delete: register("DELETE") }, {}, {}, {}, {});

async function identity() {
  const res = {
    statusCode: 200, sent: false, payload: null,
    status(code) { this.statusCode = code; return this; },
    send(payload) { this.sent = true; this.payload = payload; return this; },
  };
  await routes["GET /api/compass/identity/:discordId"]({ params: { discordId: "100000000000000001" } }, res);
  return res;
}

const staff = { userId: 1, uuid: "u", username: "Mod", discordId: "100000000000000001" };

describe("Compass identity lookup", () => {
  it("reports a working staff account", async () => {
    c.user = staff;
    const res = await identity();
    expect(res.payload.data.isStaff).toBe(true);
  });

  it("does not report a disabled account as staff", async () => {
    c.user = { ...staff, account_disabled: 1 };
    const res = await identity();
    expect(res.statusCode).toBe(404);
    expect(res.payload.success).toBe(false);
  });
});
