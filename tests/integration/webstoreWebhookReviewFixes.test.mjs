/**
 * Stripe webhook review fixes:
 *  - a paid checkout on a price archived since still grants its commands
 *  - a subscription checkout that has not been paid yet grants nothing
 *  - a subscription Stripe ends without a "deleted" event is still revoked
 *  - a renewal tells the grant step which invoice it is for
 *  - payloads from Stripe API 2025-03-31.basil and later, which moved fields
 */
import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = {};
const names = [
  "claimWebhookEvent", "completeWebhookEvent", "releaseWebhookEvent", "recordWebhookEvent", "isWebhookEventCompleted",
  "getSubscriptionByStripeId", "getPurchaseById", "getCommandsByPriceId", "revokeSubscription", "updateSubscriptionStatus",
  "fetchStripeInvoice", "fetchInvoiceIdForPaymentIntent", "countPurchaseCommandRuns", "createRefundTransaction", "createTransactionsForPurchase",
  "fetchStripeCharge", "fetchStripeSubscription", "fulfillPurchase", "fulfillPhysicalPurchase", "fulfillSubscriptionRenewal",
  "findWebstoreItem", "isPhysicalItem", "getPurchaseByPaymentIntentId", "getPurchaseBySessionId", "getPurchaseByPrintifyOrderId",
  "getRecordedRefundCentsForCharge", "revokePurchase", "updatePurchasePayment", "updatePurchasePrintify",
  "updatePurchaseStatus", "updateSubscriptionPeriod", "upsertSubscription",
];
const webstore = Object.fromEntries(names.map((name) => [name, (store[name] = vi.fn())]));
webstore.formatPrice = (cents, currency) => `${currency} ${cents / 100}`;
const sendMail = vi.fn();
const stripeRequest = vi.fn();

vi.mock("../../controllers/webstoreController.js", () => webstore);
vi.mock("../../controllers/financeController.js", () => ({ createTransaction: vi.fn(), getDefaultWebstoreAccount: vi.fn() }));
vi.mock("../../controllers/emailController.js", () => ({ sendMail: (...args) => sendMail(...args) }));
vi.mock("../../controllers/userController.js", () => ({ UserGetter: class {} }));
vi.mock("../../controllers/discordController.js", () => ({ client: {} }));
vi.mock("../../lib/discord/webhooks.mjs", () => ({ sendWebhookMessage: vi.fn() }));
vi.mock("../../lib/webstore/stripeAdmin.mjs", () => ({ stripeRequest: (...args) => stripeRequest(...args) }));
vi.mock("../../lib/printify/client.mjs", () => ({ getOrder: vi.fn() }));

process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
const { default: routes } = await import("../../api/internal_redirect/webstore.js");
const handlers = {};
routes({ post: (path, handler) => { handlers[path] = handler; } }, { siteConfiguration: { siteName: "CFC" } });

async function deliver(type, object) {
  const body = JSON.stringify({ id: "evt_1", type, created: 100, data: { object } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac("sha256", "whsec_test").update(`${t}.${body}`).digest("hex");
  let status = 200;
  await handlers["/api/webstore/stripe/webhook"](
    { headers: { "stripe-signature": `t=${t},v1=${v1}` }, body: Buffer.from(body) },
    { status(code) { status = code; return this; }, send() {} }
  );
  return status;
}

const purchase = (change = {}) => ({
  purchaseId: 5, itemSlug: "price_old", itemName: "Diamond", purchaseType: "one_time", fulfillmentType: "digital",
  status: "pending", amountCents: 1000, currency: "aud", userId: 8,
  purchaserMinecraftUsername: "Steve", recipientMinecraftUsername: "Steve", ...change,
});
const session = (change = {}) => ({
  id: "cs_1", mode: "payment", payment_status: "paid", amount_total: 1000, currency: "aud", payment_intent: "pi_1", ...change,
});
const subscription = (change = {}) => ({
  stripeSubscriptionId: "sub_1", purchaseId: 5, purchaserUserId: 8, stripePriceId: "price_1", status: "active",
  purchaserMinecraftUsername: "Steve", recipientMinecraftUsername: "Steve", ...change,
});
const grant = [{ commandTemplate: "lp user {{ username }} parent add diamond", commandType: "minecraft" }];
const revoke = [{ commandTemplate: "lp user {{ username }} parent remove gold", commandType: "minecraft" }];

beforeEach(() => {
  for (const mock of [...Object.values(store), sendMail, stripeRequest]) mock.mockReset();
  webstore.claimWebhookEvent.mockResolvedValue(true);
  webstore.getCommandsByPriceId.mockResolvedValue({ grantCommands: grant, revokeCommands: revoke });
  webstore.isPhysicalItem.mockImplementation((item) => item?.fulfillmentType === "printify");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("checkout completed for a price archived since the checkout opened", () => {
  it("grants the price's saved commands instead of failing a paid order", async () => {
    webstore.getPurchaseBySessionId.mockResolvedValue(purchase());
    webstore.findWebstoreItem.mockResolvedValue(null);
    expect(await deliver("checkout.session.completed", session())).toBe(200);
    expect(webstore.getCommandsByPriceId).toHaveBeenCalledWith("price_old");
    const [paid, item] = webstore.fulfillPurchase.mock.calls[0];
    expect(paid.purchaseId).toBe(5);
    expect(item).toEqual({ grantCommands: grant });
  });

  it("uses the live item when the price is still on sale", async () => {
    const live = { slug: "price_old", grantCommands: grant, fulfillmentType: "digital" };
    webstore.getPurchaseBySessionId.mockResolvedValue(purchase());
    webstore.findWebstoreItem.mockResolvedValue(live);
    await deliver("checkout.session.completed", session());
    expect(webstore.fulfillPurchase.mock.calls[0][1]).toBe(live);
  });

  it("does not turn a physical order into a digital one", async () => {
    webstore.getPurchaseBySessionId.mockResolvedValue(purchase({ fulfillmentType: "printify" }));
    webstore.findWebstoreItem.mockResolvedValue(null);
    await deliver("checkout.session.completed", session());
    expect(webstore.fulfillPurchase).not.toHaveBeenCalled();
    expect(webstore.fulfillPhysicalPurchase.mock.calls[0][1]).toBeNull();
  });
});

describe("subscription checkout paid by a delayed method", () => {
  const item = { slug: "price_1", grantCommands: grant, fulfillmentType: "digital" };
  const sub = () => purchase({ purchaseType: "subscription", itemSlug: "price_1" });

  it("grants nothing while the payment is still unpaid", async () => {
    webstore.getPurchaseBySessionId.mockResolvedValue(sub());
    webstore.findWebstoreItem.mockResolvedValue(item);
    expect(await deliver("checkout.session.completed", session({ mode: "subscription", payment_status: "unpaid", subscription: "sub_1" }))).toBe(200);
    expect(webstore.updatePurchasePayment).not.toHaveBeenCalled();
    expect(webstore.upsertSubscription).not.toHaveBeenCalled();
    expect(webstore.fulfillPurchase).not.toHaveBeenCalled();
  });

  it("grants once the payment clears", async () => {
    webstore.getPurchaseBySessionId.mockResolvedValue(sub());
    webstore.findWebstoreItem.mockResolvedValue(item);
    await deliver("checkout.session.async_payment_succeeded", session({ mode: "subscription", subscription: "sub_1" }));
    expect(webstore.updatePurchasePayment.mock.calls[0][0]).toMatchObject({ purchaseId: 5, status: "paid" });
    expect(webstore.fulfillPurchase).toHaveBeenCalledTimes(1);
  });

  it("grants a subscription that needs no payment today, such as a free trial", async () => {
    webstore.getPurchaseBySessionId.mockResolvedValue(sub());
    webstore.findWebstoreItem.mockResolvedValue(item);
    await deliver("checkout.session.completed", session({ mode: "subscription", payment_status: "no_payment_required", subscription: "sub_1" }));
    expect(webstore.fulfillPurchase).toHaveBeenCalledTimes(1);
  });
});

describe("customer.subscription.updated", () => {
  const updated = (status) => deliver("customer.subscription.updated", { id: "sub_1", status });

  it("revokes when Stripe ends the subscription without ever being paid", async () => {
    webstore.getSubscriptionByStripeId.mockResolvedValue(subscription({ status: "past_due" }));
    expect(await updated("incomplete_expired")).toBe(200);
    expect(webstore.revokeSubscription.mock.calls[0][0].stripeSubscriptionId).toBe("sub_1");
    expect(webstore.revokeSubscription.mock.calls[0][1]).toEqual(revoke);
    expect(webstore.upsertSubscription.mock.calls[0][0].status).toBe("expired");
  });

  it("revokes before saving the ended status, so a failed revoke is retried", async () => {
    webstore.getSubscriptionByStripeId.mockResolvedValue(subscription());
    webstore.revokeSubscription.mockRejectedValue(new Error("database is down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await updated("canceled")).toBe(500);
    expect(webstore.upsertSubscription).not.toHaveBeenCalled();
  });

  it("does not revoke on an ordinary update", async () => {
    webstore.getSubscriptionByStripeId.mockResolvedValue(subscription());
    await updated("active");
    await updated("past_due");
    expect(webstore.revokeSubscription).not.toHaveBeenCalled();
    expect(webstore.upsertSubscription).toHaveBeenCalledTimes(2);
  });

  it("does not revoke again for one that already ended or was already revoked", async () => {
    webstore.getSubscriptionByStripeId.mockResolvedValue(subscription({ status: "cancelled" }));
    await updated("canceled");
    webstore.getSubscriptionByStripeId.mockResolvedValue(subscription({ status: "unpaid" }));
    await updated("canceled");
    expect(webstore.revokeSubscription).not.toHaveBeenCalled();
  });
});

describe("subscription renewal", () => {
  it("names the invoice, so a retry cannot queue its commands twice", async () => {
    webstore.getSubscriptionByStripeId.mockResolvedValue(subscription());
    webstore.fetchStripeSubscription.mockResolvedValue({ current_period_start: 1, current_period_end: 2 });
    await deliver("invoice.payment_succeeded", {
      id: "in_9", subscription: "sub_1", billing_reason: "subscription_cycle", amount_paid: 999, currency: "aud",
    });
    expect(webstore.fulfillSubscriptionRenewal.mock.calls[0][3]).toEqual({ invoiceId: "in_9" });
  });
});

describe("payloads from Stripe API 2025-03-31.basil and later", () => {
  const parent = { type: "subscription_details", subscription_details: { subscription: "sub_1" } };
  const stripeSub = { id: "sub_1", status: "active", items: { data: [{ current_period_start: 10, current_period_end: 20 }] } };
  const failed = (attempt) => deliver("invoice.payment_failed", {
    id: "in_9", parent, attempt_count: attempt, amount_due: 200, currency: "aud", customer_email: "steve@example.com",
  });

  beforeEach(() => {
    webstore.getSubscriptionByStripeId.mockImplementation(async (id) => (id === "sub_1" ? subscription() : null));
    webstore.getPurchaseById.mockResolvedValue(purchase({ purchaseType: "subscription", status: "fulfilled" }));
  });

  it("renews the subscription and saves its new period", async () => {
    webstore.fetchStripeSubscription.mockResolvedValue(stripeSub);
    expect(await deliver("invoice.payment_succeeded", {
      id: "in_9", parent, billing_reason: "subscription_cycle", amount_paid: 999, currency: "aud",
    })).toBe(200);
    expect(webstore.updateSubscriptionPeriod).toHaveBeenCalledWith("sub_1", 10, 20);
    expect(webstore.fulfillSubscriptionRenewal).toHaveBeenCalledTimes(1);
    expect(webstore.createTransactionsForPurchase.mock.calls[0][0]).toMatchObject({ amountCents: 999, stripeRef: "invoice:in_9" });
  });

  it("emails the payer and keeps the rank on an early failure", async () => {
    expect(await failed(1)).toBe(200);
    expect(webstore.updateSubscriptionStatus).toHaveBeenCalledWith("sub_1", "past_due");
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(webstore.revokeSubscription).not.toHaveBeenCalled();
  });

  it("cancels and revokes on the last allowed failure", async () => {
    webstore.fetchStripeInvoice.mockResolvedValue({ id: "in_9", status: "open" });
    expect(await failed(3)).toBe(200);
    expect(stripeRequest.mock.calls[0].slice(0, 2)).toEqual(["DELETE", "subscriptions/sub_1"]);
    expect(webstore.revokeSubscription).toHaveBeenCalledTimes(1);
    expect(webstore.updateSubscriptionStatus.mock.calls[0].slice(0, 2)).toEqual(["sub_1", "cancelled"]);
  });

  it("keeps the billing period on customer.subscription.updated", async () => {
    await deliver("customer.subscription.updated", stripeSub);
    expect(webstore.upsertSubscription.mock.calls[0][0]).toMatchObject({ currentPeriodStart: 10, currentPeriodEnd: 20 });
  });

  it("matches a refunded or disputed subscription payment that does not name its invoice", async () => {
    webstore.fetchInvoiceIdForPaymentIntent.mockResolvedValue("in_9");
    webstore.fetchStripeInvoice.mockResolvedValue({ id: "in_9", parent });
    webstore.fetchStripeCharge.mockResolvedValue({ id: "ch_1", payment_intent: "pi_9" });
    webstore.getRecordedRefundCentsForCharge.mockResolvedValue(0);
    await deliver("charge.refunded", { id: "ch_1", payment_intent: "pi_9", amount_refunded: 200, refunded: true, currency: "aud" });
    await deliver("charge.dispute.closed", { id: "dp_1", charge: "ch_1", payment_intent: "pi_9", status: "lost", amount: 200, currency: "aud" });
    expect(webstore.fetchInvoiceIdForPaymentIntent.mock.calls).toEqual([["pi_9"], ["pi_9"]]);
    expect(webstore.createRefundTransaction.mock.calls.map(([call]) => call.stripeRef)).toEqual(["refund:ch_1:200", "dispute:dp_1"]);
  });

  it("ignores a refund for a payment the store did not take", async () => {
    webstore.fetchInvoiceIdForPaymentIntent.mockResolvedValue(null);
    expect(await deliver("charge.refunded", { id: "ch_2", payment_intent: "pi_x", amount_refunded: 200, refunded: true })).toBe(200);
    expect(webstore.createRefundTransaction).not.toHaveBeenCalled();
  });
});
