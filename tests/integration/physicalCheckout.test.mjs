/** Shipping form for physical items: typed addresses work, and problems are explained. */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ejs from "ejs";
import Fastify from "fastify";
import fastifyFormbody from "@fastify/formbody";
import { beforeEach, describe, expect, it, vi } from "vitest";

const quote = vi.fn();
const pending = vi.fn();
const item = { slug: "keychain", displayName: "Keychain", stripePriceId: "price_1", priceCents: 1000, currency: "aud" };

vi.mock("../../api/common.js", () => ({
  getGlobalImage: async () => "", isLoggedIn: () => true, setBannerCookie: vi.fn(),
}));
vi.mock("../../lib/userRateLimit.mjs", () => ({ allowUserAction: () => true }));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: async () => null }));
vi.mock("../../controllers/webstoreController.js", () => {
  const names = ["createStripeBillingPortalSession", "getBillingCustomerForPurchaser", "getPurchaseHistory",
    "getPurchaseHistoryCount", "getReceivedGifts", "getReceivedGiftsCount", "getUserSubscriptions", "getWebstoreItems",
    "preferredCurrencyFromLocale", "syncStripeStorefrontCategories", "countUserItemPurchases", "getPurchaseBySessionId"];
  return {
    ...Object.fromEntries(names.map((name) => [name, vi.fn()])),
    findWebstoreItem: async () => item,
    isPhysicalItem: () => true,
    formatPrice: () => "$10.00",
    quotePhysicalShipping: (...args) => quote(...args),
    createStripeCheckoutSession: async () => ({ id: "cs_1", url: "https://pay.example/cs_1" }),
    createPendingPurchase: (...args) => pending(...args),
  };
});
vi.mock("../../lib/printify/client.mjs", () => ({
  isPrintifyConfigured: () => true,
  PrintifyError: class extends Error {},
}));
vi.mock("../../controllers/webstoreCategoryController.js", () => ({ getAllCategories: async () => [] }));
vi.mock("../../controllers/userController.js", () => ({
  UserGetter: class { byUserId = async () => ({ userId: 1, username: "Steve" }); },
}));
vi.mock("../../controllers/webstoreItemSettingsController.js", () => ({
  getAllItemSettings: async () => new Map(), getAllItemRankAccess: async () => new Map(),
}));
vi.mock("../../controllers/rankCatalogController.js", () => ({ getRankCatalogForPublicPage: vi.fn() }));
vi.mock("../../lib/webstore/catalogVisibility.mjs", () => ({
  applyItemSettings: (items) => items, groupByCategory: vi.fn(),
  isPubliclyVisible: () => true, viewerMeetsRankRequirement: () => true,
}));

const { default: webstoreRoutes } = await import("../../routes/webstoreRoutes.js");
const { countryCode, shippingQuoteError } = await import("../../lib/webstore/shippingAddress.mjs");

const template = readFileSync("views/modules/webstore/ship.ejs", "utf8");
const alert = readFileSync("views/partials/alert.ejs", "utf8");
const typed = {
  itemSlug: "keychain", shipName: "Sam Lee", shipEmail: "sam@example.com", shipAddress1: "142B Example Street",
  shipCity: "Ipswich", shipRegion: "Queensland", shipZip: "4305", shipCountry: "Australia",
};

async function checkout(body) {
  const app = Fastify();
  await app.register(fastifyFormbody);
  app.decorateReply("view", function (name, data) {
    // The page's own markup; the shared header, menu and footer are left out.
    const includer = (path) => ({ template: path.includes("alert") ? alert : " " });
    return this.type("text/html").send(ejs.render(template, data, { includer }));
  });
  app.addHook("onRequest", async (req) => {
    req.session = { user: { userId: 1, username: "Steve", email: "account@example.com" } };
    req.cookies = {};
  });
  webstoreRoutes(app, {}, { webstore: true });
  return app.inject({
    method: "POST", url: "/webstore/checkout",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams(body).toString(),
  });
}

beforeEach(() => {
  quote.mockReset().mockResolvedValue(500);
  pending.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("physical item checkout", () => {
  it("accepts a typed address that no suggestion matched, with the country's full name", async () => {
    const res = await checkout(typed);
    expect(res.headers.location).toBe("https://pay.example/cs_1");
    expect(quote.mock.calls[0][1]).toMatchObject({ address1: "142B Example Street", country: "AU", zip: "4305" });
    expect(pending.mock.calls[0][0].shippingAddress.country).toBe("AU");
  });

  it("asks for the address when it was not sent yet", async () => {
    expect((await checkout({ itemSlug: "keychain" })).headers.location).toBe("/webstore/ship?item=keychain");
  });

  it("names what is missing and keeps what was typed", async () => {
    const res = await checkout({ ...typed, shipZip: "" });
    expect(res.body).toContain("Please fill in: postcode.");
    expect(res.body).toContain('value="142B Example Street"');
    expect(quote).not.toHaveBeenCalled();
  });

  it("explains a refusal by the shipping partner and keeps what was typed", async () => {
    quote.mockRejectedValue(Object.assign(new Error("refused"), { status: 400, body: { errors: { reason: "address_to.zip: invalid" } } }));
    const res = await checkout({ ...typed, shipCity: '"><script>x' });
    expect(res.body).toContain("accept your postcode");
    expect(res.body).toContain('value="142B Example Street"');
    expect(res.body).not.toContain("<script>x");
  });
});

it("reads countries by code or name", () => {
  expect(["au", "Australia", " new zealand ", "UK", "USA", "Atlantis", "ZZ", ""].map(countryCode))
    .toEqual(["AU", "AU", "NZ", "GB", "US", null, null, null]);
});

it("does not blame the address when the shipping partner is down", () => {
  expect(shippingQuoteError({ status: 503 })).toContain("try again in a minute");
  expect(shippingQuoteError(new Error("network"))).toContain("try again in a minute");
});

it("keeps the typed house number when a suggestion has none", () => {
  const page = vm.createContext({ document: { getElementById: () => null } });
  vm.runInContext(readFileSync("assets/js/shippingAddress.js", "utf8"), page);
  const street = (text, place) => page.addressStreet(text, place);
  expect(street("142B example st", { street: "Example Street" })).toBe("142B Example Street");
  expect(street("Unit 3/14 example", { street: "Example Street", housenumber: "14" })).toBe("Unit 3/14 Example Street");
  // A shop further along the same street must not replace the typed number.
  expect(street("57 example st", { street: "Example Street", housenumber: "75" })).toBe("57 Example Street");
  expect(street("example st", { street: "Example Street", housenumber: "14" })).toBe("14 Example Street");
  expect(street("example st", { street: "Example Street" })).toBe("Example Street");
  expect(page.addressTown({ countrycode: "AU", city: "Brisbane", district: "Ipswich" })).toBe("Ipswich");
  expect(page.addressTown({ countrycode: "US", city: "Southport", district: "Downtown" })).toBe("Southport");
});
