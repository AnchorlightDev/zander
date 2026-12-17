import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Shared mocks ───────────────────────────────────────────────────────────

const sent = [];
vi.mock("../../lib/discord/webhooks.mjs", () => ({
  sendWebhookMessage: (_hook, embed) => sent.push(embed.getJSON().embeds[0]),
}));
const config = { discord: { webhooks: { staffChannel: "https://discord.com/api/webhooks/1/x" } } };
vi.mock("module", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createRequire: () => () => config };
});

const sqlCalls = [];
let reportRows = [];
vi.mock("../../controllers/databaseController.js", () => ({
  default: {
    query(sql, params, cb) {
      sqlCalls.push({ sql, params });
      if (sql.includes("FROM webstoreStripeCommands")) return cb(null, [{ commandId: 7, action: "grant", commandType: "minecraft", commandTemplate: "ee give {{ username }} fox" }]);
      if (sql.startsWith("UPDATE reports")) return cb(null, { affectedRows: 1 });
      if (sql.includes("FROM reports")) return cb(null, reportRows);
      return cb(null, []);
    },
  },
}));
vi.mock("../../controllers/discordController.js", () => ({ client: {} }));
vi.mock("../../services/profileService.js", () => ({ getUserPunishments: async () => ({}) }));
vi.mock("../../controllers/discordPunishmentController.js", () => ({ getDiscordPunishmentsForProfile: async () => [], getWebPunishments: async () => [] }));
vi.mock("../../controllers/supportTicketController.js", () => ({}));
vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));

const items = [
  { stripePriceId: "price_fox", stripeProductId: "prod_fox", displayName: "Fox Pet", priceCents: 100, currency: "aud", purchaseType: "one_time", giftable: true, grantCommands: [{}], revokeCommands: [] },
  { stripePriceId: "price_fan", stripeProductId: "prod_fan", displayName: "Fanfare Trail", priceCents: 150, currency: "aud", purchaseType: "one_time", giftable: true, grantCommands: [], revokeCommands: [] },
];
const settings = new Map();
const webstore = {
  getWebstoreItems: vi.fn(async () => items),
  getPurchaseHistory: vi.fn(async () => []),
  getCommandById: vi.fn(async (id) => (id === 7 ? { commandId: 7, stripePriceId: "price_fox" } : { commandId: id, stripePriceId: "price_other" })),
  createCommand: vi.fn(async () => 8),
  updateCommand: vi.fn(async () => {}),
  deleteCommand: vi.fn(async () => {}),
  copyPriceConfiguration: vi.fn(async () => ({ commandsCopied: 1 })),
  invalidateStripeCatalogCache: vi.fn(),
};
vi.mock("../../controllers/webstoreController.js", () => webstore);
vi.mock("../../controllers/webstoreCategoryController.js", () => ({
  getAllCategories: async () => [{ id: 3, name: "Pets", visible: true, sortOrder: 0 }],
}));
vi.mock("../../controllers/webstoreItemSettingsController.js", () => ({
  getAllItemSettings: async () => [...settings.values()],
  getItemSettings: async (id) => settings.get(id) || null,
  upsertItemSettings: vi.fn(async (id, s) => settings.set(id, { stripePriceId: id, ...s })),
  getAllItemRankAccess: async () => new Map(),
  setItemRankAccess: vi.fn(async () => {}),
}));

const stripe = await import("../../lib/webstore/stripeAdmin.mjs");
const { webstoreTools, findProduct, resolveCategory } = await import("../../lib/mcp/tools/webstore.mjs");
const { moderationTools } = await import("../../lib/mcp/tools/moderation.mjs");
const tool = (list, name) => list.find((t) => t.name === name);
const manager = { user: { userId: 5, username: "Ben", permissions: ["zander.web.webstore.manage", "zander.web.reports", "zander.web.reports.manage"] } };

beforeEach(() => {
  sent.length = 0;
  sqlCalls.length = 0;
  settings.clear();
  vi.clearAllMocks();
});

// ── Stripe helper ──────────────────────────────────────────────────────────

describe("stripeAdmin", () => {
  it("encodes nested params the Stripe way", () => {
    const body = stripe.encodeForm({ name: "Fox", metadata: { giftable: null }, images: ["https://x/a.png"], default_price_data: { unit_amount: 150, recurring: undefined } }).toString();
    expect(decodeURIComponent(body)).toBe("name=Fox&metadata[giftable]=&images[0]=https://x/a.png&default_price_data[unit_amount]=150");
  });

  it("turns dollars into cents and refuses odd amounts", () => {
    expect(stripe.toCents(1.5)).toBe(150);
    expect(stripe.toCents(0.29)).toBe(29);
    expect(() => stripe.toCents(0)).toThrow();
    expect(() => stripe.toCents(1.234)).toThrow(/two decimal/);
  });

  describe("changePrice", () => {
    const calls = [];
    beforeEach(() => {
      calls.length = 0;
      process.env.STRIPE_SECRET_KEY = "sk_test_x";
      vi.stubGlobal("fetch", vi.fn(async (url, opts) => {
        const path = url.replace("https://api.stripe.com/v1/", "").split("?")[0];
        calls.push(`${opts.method} ${path}${opts.body ? ` ${decodeURIComponent(opts.body)}` : ""}`);
        const body = path === "prices/price_old"
          ? (opts.method === "GET" ? { id: "price_old", product: "prod_1", unit_amount: 100, currency: "aud", tax_behavior: "unspecified", metadata: {} } : {})
          : path === "prices" ? { id: "price_new" }
          : path === "products/prod_1" ? { id: "prod_1", default_price: "price_old" }
          : {};
        return { ok: true, json: async () => body };
      }));
    });
    afterEach(() => vi.unstubAllGlobals());

    it("makes a new inactive price, copies config, then swaps the default and archives the old", async () => {
      const copy = vi.fn(async () => calls.push("copy"));
      const out = await stripe.changePrice("price_old", 150, copy);
      expect(out).toMatchObject({ priceId: "price_new", oldPriceId: "price_old", oldAmount: 100 });
      expect(copy).toHaveBeenCalledWith("price_old", "price_new");
      expect(calls).toEqual([
        "GET prices/price_old",
        "POST prices product=prod_1&unit_amount=150&currency=aud&active=false",
        "copy",
        "POST prices/price_new active=true",
        "GET products/prod_1",
        "POST products/prod_1 default_price=price_new",
        "POST prices/price_old active=false",
      ]);
    });

    it("does nothing when the amount is the same", async () => {
      const copy = vi.fn();
      expect(await stripe.changePrice("price_old", 100, copy)).toMatchObject({ unchanged: true });
      expect(copy).not.toHaveBeenCalled();
    });
  });
});

// ── Webstore tools ─────────────────────────────────────────────────────────

describe("webstore product tools", () => {
  it("finds products by id or name and categories by name", () => {
    expect(findProduct(items, "price_fan").displayName).toBe("Fanfare Trail");
    expect(findProduct(items, "prod_fox").stripePriceId).toBe("price_fox");
    expect(findProduct(items, "fanfare").stripePriceId).toBe("price_fan");
    expect(() => findProduct(items, "dragon")).toThrow(/No live product/);
    const cats = [{ id: 3, name: "Pets" }];
    expect(resolveCategory(cats, "pets")).toBe(3);
    expect(resolveCategory(cats, "")).toBeNull();
    expect(() => resolveCategory(cats, "Hats")).toThrow(/Categories: Pets/);
  });

  it("needs the manage node to edit", async () => {
    await expect(
      tool(webstoreTools, "webstore_update_product").handler({ product: "price_fox", visible: false }, { user: { permissions: ["zander.web.webstore"] } })
    ).rejects.toThrow(/zander.web.webstore.manage/);
  });

  it("changes storefront settings without touching Stripe", async () => {
    const out = await tool(webstoreTools, "webstore_update_product").handler({ product: "Fox Pet", category: "Pets", visible: false }, manager);
    expect(out.changed).toEqual(["category", "visible"]);
    expect(settings.get("price_fox")).toMatchObject({ categoryId: 3, visible: false, sortOrder: 0 });
    expect(webstore.copyPriceConfiguration).not.toHaveBeenCalled();
  });

  it("only edits commands that belong to the product", async () => {
    const t = tool(webstoreTools, "webstore_product_commands");
    await expect(t.handler({ product: "price_fox", remove: [99] }, manager)).rejects.toThrow(/doesn't belong/);
    const out = await t.handler({ product: "price_fox", add: [{ action: "grant", command: "/ee give {{ username }} fanfare" }], remove: [7] }, manager);
    expect(webstore.createCommand).toHaveBeenCalledWith(expect.objectContaining({ stripePriceId: "price_fox", commandTemplate: "ee give {{ username }} fanfare", commandType: "minecraft" }));
    expect(webstore.deleteCommand).toHaveBeenCalledWith(7);
    expect(out.commands[0]).toMatchObject({ commandId: 7, action: "grant" });
  });
});

// ── Reports ────────────────────────────────────────────────────────────────

describe("report handling", () => {
  it("lists open reports by default", async () => {
    reportRows = [{ reportId: 4, reportedUser: "Griefer", reportReason: "x", reportPlatform: "WEB", status: "open" }];
    const out = await tool(moderationTools, "reports_list").handler({});
    expect(sqlCalls[0].sql).toMatch(/WHERE r\.status = \?/);
    expect(sqlCalls[0].params).toEqual(["open", 25]);
    expect(out[0]).toMatchObject({ reportId: 4, status: "open" });
  });

  it("resolves reports with a note and tells the staff channel", async () => {
    reportRows = [{ reportId: 4, reportedUser: "Griefer", reportReason: "Griefing spawn", status: "open" }];
    const t = tool(moderationTools, "reports_handle");
    await expect(t.handler({ reportIds: [4], outcome: "resolved" }, manager)).rejects.toThrow(/note/);
    await expect(t.handler({ reportIds: [4], outcome: "resolved", note: "x" }, { user: { permissions: ["zander.web.reports"] } })).rejects.toThrow(/reports.manage/);

    await t.handler({ reportIds: [4], outcome: "resolved", note: "Banned 7d" }, manager);
    const update = sqlCalls.find((c) => c.sql.startsWith("UPDATE reports"));
    expect(update.params).toEqual(["resolved", 5, "Banned 7d", [4]]);
    expect(sent[0]).toMatchObject({ title: "Report Resolved" });
    expect(sent[0].description).toMatch(/#4 Griefer/);
  });

  it("refuses unknown report ids", async () => {
    reportRows = [];
    await expect(tool(moderationTools, "reports_handle").handler({ reportIds: [9], outcome: "dismissed", note: "n" }, manager)).rejects.toThrow(/No report 9/);
  });
});
