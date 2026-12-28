/**
 * Checkout must refuse, not allow, when it cannot read the hidden and
 * rank-restricted settings, and a per-account limit must count a checkout that
 * is already being paid in another tab.
 */
import Fastify from "fastify";
import fastifyFormbody from "@fastify/formbody";
import { beforeEach, describe, expect, it, vi } from "vitest";

const c = vi.hoisted(() => ({
  item: null, settings: null, rankAccess: null, owned: null, expire: null, createSession: null, pending: null, banner: null,
  physical: false,
}));

vi.mock("../../api/common.js", () => ({
  getGlobalImage: async () => "", isLoggedIn: () => true, setBannerCookie: (...args) => c.banner(...args),
}));
vi.mock("../../lib/userRateLimit.mjs", () => ({ allowUserAction: () => true }));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: async () => null }));
vi.mock("../../controllers/webstoreController.js", () => {
  const names = ["createStripeBillingPortalSession", "getBillingCustomerForPurchaser", "getPurchaseHistory",
    "getPurchaseHistoryCount", "getReceivedGifts", "getReceivedGiftsCount", "getUserSubscriptions", "getWebstoreItems",
    "preferredCurrencyFromLocale", "syncStripeStorefrontCategories", "getPurchaseBySessionId", "quotePhysicalShipping"];
  return {
    ...Object.fromEntries(names.map((name) => [name, vi.fn()])),
    findWebstoreItem: async () => c.item,
    isPhysicalItem: () => c.physical,
    formatPrice: () => "$10.00",
    countUserItemPurchases: (...args) => c.owned(...args),
    expireOpenCheckouts: (...args) => c.expire(...args),
    createStripeCheckoutSession: (...args) => c.createSession(...args),
    createPendingPurchase: (...args) => c.pending(...args),
  };
});
vi.mock("../../lib/printify/client.mjs", () => ({ isPrintifyConfigured: () => true, PrintifyError: class extends Error {} }));
vi.mock("../../controllers/webstoreCategoryController.js", () => ({ getAllCategories: async () => [] }));
vi.mock("../../controllers/userController.js", () => ({ UserGetter: class {} }));
vi.mock("../../controllers/webstoreItemSettingsController.js", () => ({
  getAllItemSettings: () => c.settings(), getAllItemRankAccess: () => c.rankAccess(),
}));
vi.mock("../../controllers/rankCatalogController.js", () => ({ getRankCatalogForPublicPage: vi.fn() }));

const { default: webstoreRoutes } = await import("../../routes/webstoreRoutes.js");

async function request(method, url, body) {
  const app = Fastify();
  await app.register(fastifyFormbody);
  app.decorateReply("view", function () { return this.send("ship form"); });
  app.addHook("onRequest", async (req) => {
    req.session = { user: { userId: 4, username: "Steve", email: "steve@example.test", permissions: [] } };
    req.cookies = {};
  });
  webstoreRoutes(app, {}, { webstore: true });
  return app.inject({
    method, url,
    headers: body ? { "content-type": "application/x-www-form-urlencoded" } : {},
    payload: body ? new URLSearchParams(body).toString() : undefined,
  });
}
const checkout = () => request("POST", "/webstore/checkout", { itemSlug: "price_1" });

beforeEach(() => {
  c.item = { slug: "price_1", stripePriceId: "price_1", displayName: "Diamond", priceCents: 1000, currency: "aud", purchaseType: "one_time", giftable: true };
  c.physical = false;
  c.settings = vi.fn(async () => []);
  c.rankAccess = vi.fn(async () => new Map());
  c.owned = vi.fn(async () => 0);
  c.expire = vi.fn(async () => 0);
  c.createSession = vi.fn(async () => ({ id: "cs_1", url: "https://pay.example/cs_1" }));
  c.pending = vi.fn(async () => 1);
  c.banner = vi.fn();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("checkout when the storefront settings cannot be read", () => {
  it("goes to Stripe when everything can be read", async () => {
    expect((await checkout()).headers.location).toBe("https://pay.example/cs_1");
  });

  it("refuses when the rank restrictions cannot be read", async () => {
    c.rankAccess = vi.fn(async () => { throw new Error("database is down"); });
    expect((await checkout()).headers.location).toBe("/webstore");
    expect(c.createSession).not.toHaveBeenCalled();
    expect(c.banner.mock.calls[0][1]).toBe("We could not check that item right now. Please try again shortly.");
  });

  it("refuses when the visibility settings cannot be read", async () => {
    c.settings = vi.fn(async () => { throw new Error("database is down"); });
    expect((await checkout()).headers.location).toBe("/webstore");
    expect(c.createSession).not.toHaveBeenCalled();
  });

  it("still refuses a rank-restricted item for a player without the rank", async () => {
    c.rankAccess = vi.fn(async () => new Map([["price_1", ["diamond"]]]));
    expect((await checkout()).headers.location).toBe("/webstore");
    expect(c.createSession).not.toHaveBeenCalled();
    expect(c.banner.mock.calls[0][1]).toBe("That item is not available to your rank.");
  });

  it("does not show the shipping form for a physical item either", async () => {
    c.physical = true;
    c.rankAccess = vi.fn(async () => { throw new Error("database is down"); });
    const res = await request("GET", "/webstore/ship?item=price_1");
    expect(res.headers.location).toBe("/webstore");
    expect(res.body).not.toContain("ship form");
  });
});

describe("per-account purchase limit", () => {
  beforeEach(() => { c.item.purchaseLimit = 1; });

  it("closes the buyer's other open checkouts before opening a new one", async () => {
    expect((await checkout()).headers.location).toBe("https://pay.example/cs_1");
    expect(c.expire).toHaveBeenCalledWith(4, "price_1");
  });

  it("refuses when an earlier checkout is already being paid", async () => {
    c.expire = vi.fn(async () => 1);
    expect((await checkout()).headers.location).toBe("/webstore");
    expect(c.createSession).not.toHaveBeenCalled();
    expect(c.banner.mock.calls[0][1]).toContain("reached the limit");
  });

  it("leaves other checkouts alone for an item with no limit", async () => {
    delete c.item.purchaseLimit;
    await checkout();
    expect(c.expire).not.toHaveBeenCalled();
  });
});
