/** Compass and Claude sign-in: a session that skipped the second step must sign in again. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const state = {};
const finished = vi.fn(async (req, res) => { res.writeHead(200); res.end("granted"); });

vi.mock("../../controllers/oidcController.js", () => ({
  getOidcProvider: async () => ({
    interactionDetails: async () => ({ params: { client_id: "compass" }, uid: "abc" }),
    interactionFinished: finished,
    Grant: class { save = async () => "grant"; },
  }),
}));
vi.mock("../../lib/oidc/accounts.mjs", () => ({ resolveStaffStatus: async () => ({ ok: true, user: { userId: 1 } }) }));
vi.mock("../../lib/oidc/denial.mjs", () => ({ explainDenial: vi.fn() }));
vi.mock("../../lib/mcp/oidcConfig.mjs", () => ({ applyGrantScopes: vi.fn() }));
// The login page would call this account a player; Compass decides who is staff by its own ranks.
vi.mock("../../controllers/userController.js", () => ({ getUserPermissions: async () => ["some.perk"] }));

const { registerOidcInteractions } = await import("../../routes/oidcRoutes.js");

async function visit(user) {
  const app = Fastify();
  state.destroy = vi.fn();
  app.decorateRequest("session", null);
  app.addHook("onRequest", async (req) => { req.session = { user, destroy: state.destroy }; });
  registerOidcInteractions(app);
  return app.inject("/oidc/interaction/abc");
}

beforeEach(() => { finished.mockClear(); });

describe("OIDC sign-in and the second step", () => {
  it("ends a password-only session and sends them to sign in, whatever the login page thinks of the rank", async () => {
    const res = await visit({ userId: 1, withoutSecondStep: true });
    expect(res.headers.location).toBe("/login?returnTo=%2Foidc%2Finteraction%2Fabc");
    expect(state.destroy).toHaveBeenCalled();
    expect(finished).not.toHaveBeenCalled();
  });

  it("lets staff through after a second step", async () => {
    expect((await visit({ userId: 1 })).body).toBe("granted");
  });
});
