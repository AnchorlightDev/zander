/**
 * The Printify webhook is public and unsigned. It used to mark any purchase
 * shipped and email whatever tracking link the request carried, and it listened
 * for a topic Printify never sends.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const c = vi.hoisted(() => ({
  byOrder: vi.fn(),
  byId: vi.fn(),
  update: vi.fn(),
  getOrder: vi.fn(),
  sendMail: vi.fn(),
}));

vi.mock("../../controllers/webstoreController.js", () => {
  const names = [
    "claimWebhookEvent", "completeWebhookEvent", "releaseWebhookEvent", "recordWebhookEvent", "isWebhookEventCompleted",
    "getSubscriptionByStripeId", "getCommandsByPriceId", "revokeSubscription", "updateSubscriptionStatus",
    "fetchStripeInvoice", "countPurchaseCommandRuns", "createRefundTransaction", "createTransactionsForPurchase",
    "fetchStripeCharge", "fetchStripeSubscription", "fulfillPurchase", "fulfillPhysicalPurchase", "fulfillSubscriptionRenewal",
    "findWebstoreItem", "isPhysicalItem", "getPurchaseByPaymentIntentId", "getPurchaseBySessionId",
    "getRecordedRefundCentsForCharge", "revokePurchase", "updatePurchasePayment",
    "updatePurchaseStatus", "updateSubscriptionPeriod", "upsertSubscription", "formatPrice",
  ];
  return {
    ...Object.fromEntries(names.map((name) => [name, vi.fn()])),
    getPurchaseByPrintifyOrderId: c.byOrder,
    getPurchaseById: c.byId,
    updatePurchasePrintify: c.update,
  };
});
vi.mock("../../controllers/financeController.js", () => ({ createTransaction: vi.fn(), getDefaultWebstoreAccount: vi.fn() }));
vi.mock("../../controllers/emailController.js", () => ({ sendMail: c.sendMail }));
vi.mock("../../controllers/userController.js", () => ({ UserGetter: class {} }));
vi.mock("../../controllers/discordController.js", () => ({ client: {} }));
vi.mock("../../lib/discord/webhooks.mjs", () => ({ sendWebhookMessage: vi.fn() }));
vi.mock("../../lib/printify/client.mjs", () => ({ getOrder: c.getOrder }));

const { printifyWebhookRoute } = await import("../../api/internal_redirect/webstore.js");
let handler;
printifyWebhookRoute({ post: (_path, fn) => { handler = fn; } }, { siteConfiguration: { siteName: "CFC" } });

async function deliver(body) {
  const res = { code: 200, status(code) { this.code = code; return this; }, send() { return this; } };
  await handler({ body }, res);
  return res.code;
}

const purchase = (change = {}) => ({
  purchaseId: 7, fulfillmentType: "printify", printifyOrderId: "ord_real", status: "fulfilled",
  printifyStatus: "in_production", shipEmail: "buyer@example.test", shipName: "Buyer", itemName: "Keychain", ...change,
});
// What Printify sends: the order id, and tracking under resource.data.carrier.
const shipped = (orderId = "ord_real") => ({
  type: "order:shipment:created",
  resource: { id: orderId, type: "order", data: { carrier: { code: "USPS", tracking_number: "FORGED", tracking_url: "https://evil.test/track" } } },
});

beforeEach(() => {
  for (const mock of Object.values(c)) mock.mockReset();
  c.byOrder.mockImplementation(async (id) => (id === "ord_real" ? purchase() : null));
  c.getOrder.mockResolvedValue({ id: "ord_real", shipments: [{ carrier: "usps", number: "9400", url: "https://tools.usps.com/t/9400" }] });
});

describe("Printify shipping webhook", () => {
  it("handles Printify's real shipment event and emails tracking taken from Printify's API", async () => {
    expect(await deliver(shipped())).toBe(200);
    expect(c.getOrder).toHaveBeenCalledWith("ord_real");
    expect(c.update).toHaveBeenCalledWith({ purchaseId: 7, printifyStatus: "shipped", status: "fulfilled" });
    const locals = c.sendMail.mock.calls[0][3];
    expect(c.sendMail.mock.calls[0][0]).toBe("buyer@example.test");
    expect(locals).toMatchObject({ trackingNumber: "9400", trackingUrl: "https://tools.usps.com/t/9400", carrier: "usps" });
  });

  it("ignores a forged update that names a purchase by its sequential id", async () => {
    // The old handler trusted external_id and the tracking link in the body.
    c.byId.mockResolvedValue(purchase({ fulfillmentType: "digital", printifyOrderId: null, status: "pending" }));
    await deliver({
      type: "order:shipping-update",
      resource: { external_id: "zander-7", shipments: [{ tracking_number: "x", tracking_url: "https://evil.test" }] },
    });
    expect(c.update).not.toHaveBeenCalled();
    expect(c.sendMail).not.toHaveBeenCalled();
    expect(c.getOrder).not.toHaveBeenCalled();
  });

  it("does nothing when Printify says the order has not shipped", async () => {
    c.getOrder.mockResolvedValue({ id: "ord_real" });
    await deliver(shipped());
    expect(c.update).not.toHaveBeenCalled();
    expect(c.sendMail).not.toHaveBeenCalled();
  });

  it("does not email again for an order already marked shipped", async () => {
    c.byOrder.mockResolvedValue(purchase({ printifyStatus: "shipped" }));
    await deliver(shipped());
    expect(c.sendMail).not.toHaveBeenCalled();
  });

  it("drops a tracking link that is not http or https", async () => {
    c.getOrder.mockResolvedValue({ shipments: [{ carrier: "usps", number: "9400", url: "javascript:alert(1)" }] });
    await deliver(shipped());
    expect(c.sendMail.mock.calls[0][3].trackingUrl).toBeNull();
  });

  it("answers 500 so Printify retries when its API cannot be reached", async () => {
    c.getOrder.mockRejectedValue(new Error("timeout"));
    expect(await deliver(shipped())).toBe(500);
    expect(c.update).not.toHaveBeenCalled();
  });

  it("ignores unknown orders, other topics and junk bodies", async () => {
    expect(await deliver(shipped("ord_other"))).toBe(200);
    expect(await deliver({ type: "order:created", resource: { id: "ord_real" } })).toBe(200);
    expect(await deliver({ type: "order:shipment:created", resource: "nope" })).toBe(200);
    expect(await deliver(undefined)).toBe(200);
    expect(c.update).not.toHaveBeenCalled();
  });
});
