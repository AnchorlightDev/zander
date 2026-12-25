import crypto from "node:crypto";
import ejs from "ejs";
import fs from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = {};
const fn = (name) => (store[name] = vi.fn());
const names = [
  "claimWebhookEvent", "completeWebhookEvent", "releaseWebhookEvent", "recordWebhookEvent", "isWebhookEventCompleted",
  "getSubscriptionByStripeId", "getPurchaseById", "getCommandsByPriceId", "revokeSubscription", "updateSubscriptionStatus",
  "fetchStripeInvoice", "countPurchaseCommandRuns", "createRefundTransaction", "createTransactionsForPurchase",
  "fetchStripeCharge", "fetchStripeSubscription", "fulfillPurchase", "fulfillPhysicalPurchase", "fulfillSubscriptionRenewal",
  "findWebstoreItem", "isPhysicalItem", "getPurchaseByPaymentIntentId", "getPurchaseBySessionId",
  "getRecordedRefundCentsForCharge", "revokePurchase", "updatePurchasePayment", "updatePurchasePrintify",
  "updatePurchaseStatus", "updateSubscriptionPeriod", "upsertSubscription",
];
const webstore = Object.fromEntries(names.map((name) => [name, fn(name)]));
webstore.formatPrice = (cents, currency) => `${currency} ${cents / 100}`;
const sendMail = vi.fn();
const byUserId = vi.fn();
const notify = vi.fn();

vi.mock("../../controllers/webstoreController.js", () => webstore);
vi.mock("../../controllers/financeController.js", () => ({ createTransaction: vi.fn(), getDefaultWebstoreAccount: vi.fn() }));
vi.mock("../../controllers/emailController.js", () => ({ sendMail: (...args) => sendMail(...args) }));
vi.mock("../../controllers/userController.js", () => ({ UserGetter: class { byUserId(id) { return byUserId(id); } } }));
vi.mock("../../controllers/discordController.js", () => ({ client: {} }));
vi.mock("../../lib/discord/webhooks.mjs", () => ({ sendWebhookMessage: (...args) => notify(...args) }));

process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
process.env.STRIPE_SECRET_KEY = "sk_test";
const { default: routes } = await import("../../api/internal_redirect/webstore.js");
const handlers = {};
routes({ post: (path, handler) => { handlers[path] = handler; } }, {
  siteConfiguration: { siteName: "CFC", siteUrl: "https://site.test" },
  discord: { webhooks: { webstoreChannel: "https://discord.test/hook" } },
});

async function deliver(type, object) {
  const body = JSON.stringify({ id: "evt_1", type, created: 1, data: { object } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac("sha256", "whsec_test").update(`${t}.${body}`).digest("hex");
  let status = 200;
  await handlers["/api/webstore/stripe/webhook"](
    { headers: { "stripe-signature": `t=${t},v1=${v1}` }, body: Buffer.from(body) },
    { status(code) { status = code; return this; }, send() {} }
  );
  return status;
}

const failed = (attempt, change = {}) => deliver("invoice.payment_failed", {
  id: "in_1", subscription: "sub_1", attempt_count: attempt, amount_due: 999, currency: "aud",
  customer_email: "payer@example.test", next_payment_attempt: 1798761600, hosted_invoice_url: "https://pay.test/in_1", ...change,
});
const subscription = (change = {}) => ({
  stripeSubscriptionId: "sub_1", purchaseId: 5, purchaserUserId: 8, stripePriceId: "price_1", status: "active",
  purchaserMinecraftUsername: "Alex", recipientMinecraftUsername: "Steve", ...change,
});
let stripe; let stripeFails;
const stripeCalls = () => stripe.mock.calls.map(([url, options]) => `${options.method} ${url.replace("https://api.stripe.com/v1/", "")}`);
const email = () => ejs.render(fs.readFileSync(`views/partials/email/${sendMail.mock.calls[0][2]}`, "utf8"), sendMail.mock.calls[0][3]);

beforeEach(() => {
  for (const mock of [...Object.values(store), sendMail, byUserId, notify]) mock.mockReset();
  webstore.claimWebhookEvent.mockResolvedValue(true);
  webstore.getSubscriptionByStripeId.mockResolvedValue(subscription());
  webstore.getPurchaseById.mockResolvedValue({ itemName: "Gold Rank" });
  webstore.getCommandsByPriceId.mockResolvedValue({ grantCommands: [], revokeCommands: [{ commandTemplate: "x" }] });
  webstore.fetchStripeInvoice.mockResolvedValue({ status: "open" });
  stripeFails = {};
  stripe = vi.fn(async (url, { method }) => {
    const error = stripeFails[method];
    if (error) return { ok: false, status: 400, json: async () => ({ error: { message: error } }) };
    return { ok: true, json: async () => ({ status: method === "GET" ? "canceled" : "ok" }) };
  });
  vi.stubGlobal("fetch", stripe);
});

describe("failed subscription payments", () => {
  it.each([1, 2])("emails the payer and keeps the subscription after failure %i", async (attempt) => {
    expect(await failed(attempt)).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0].slice(0, 2)).toEqual(["payer@example.test", "[CFC] Your subscription payment failed"]);
    const html = email();
    expect(html).toContain(`${attempt} of 3`);
    expect(html).toContain("Gold Rank");
    expect(html).toContain("https://pay.test/in_1");
    expect(html).toContain("1 January 2027");
    expect(webstore.updateSubscriptionStatus).toHaveBeenCalledWith("sub_1", "past_due");
    expect(webstore.revokeSubscription).not.toHaveBeenCalled();
    expect(stripe).not.toHaveBeenCalled();
  });

  it("cancels in Stripe, removes the rank and emails after the third", async () => {
    expect(await failed(3)).toBe(200);
    expect(stripeCalls()).toEqual(["DELETE subscriptions/sub_1", "POST invoices/in_1/void"]);
    expect(webstore.revokeSubscription).toHaveBeenCalledTimes(1);
    expect(webstore.updateSubscriptionStatus).toHaveBeenCalledWith("sub_1", "cancelled", expect.any(Date));
    const html = email();
    expect(html).toContain("has been cancelled");
    expect(html).not.toContain("https://pay.test");
  });

  it("asks Stripe to retry, without emailing, when the cancel fails", async () => {
    stripeFails = { DELETE: "down", GET: "down" };
    expect(await failed(3)).toBe(500);
    expect(webstore.releaseWebhookEvent).toHaveBeenCalled();
    expect(webstore.updateSubscriptionStatus).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("carries on when a retry finds it already cancelled", async () => {
    stripeFails = { DELETE: "No such subscription" };
    expect(await failed(3)).toBe(200);
    expect(webstore.revokeSubscription).toHaveBeenCalledTimes(1);
  });

  it("does not cancel someone who has paid since", async () => {
    webstore.fetchStripeInvoice.mockResolvedValue({ status: "paid" });
    expect(await failed(3)).toBe(200);
    expect(stripe).not.toHaveBeenCalled();
    expect(webstore.updateSubscriptionStatus).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("ignores a late failure on a subscription that has ended", async () => {
    webstore.getSubscriptionByStripeId.mockResolvedValue(subscription({ status: "cancelled" }));
    expect(await failed(2)).toBe(200);
    expect(webstore.updateSubscriptionStatus).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("cancels one whose rank was already removed, without removing it again", async () => {
    webstore.getSubscriptionByStripeId.mockResolvedValue(subscription({ status: "unpaid" }));
    await failed(4);
    expect(stripeCalls()[0]).toBe("DELETE subscriptions/sub_1");
    expect(webstore.revokeSubscription).not.toHaveBeenCalled();
  });

  it("falls back to the account email, and survives a mail failure", async () => {
    byUserId.mockResolvedValue({ email: "account@example.test" });
    sendMail.mockRejectedValue(new Error("smtp down"));
    expect(await failed(1, { customer_email: null })).toBe(200);
    expect(sendMail.mock.calls[0][0]).toBe("account@example.test");
  });

  it("does not tell staff twice when Stripe confirms the cancellation", async () => {
    const comment = "Cancelled after 3 failed payments";
    await deliver("customer.subscription.deleted", { id: "sub_1", cancellation_details: { comment } });
    expect(webstore.revokeSubscription).toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    await deliver("customer.subscription.deleted", { id: "sub_1" });
    expect(notify).toHaveBeenCalledTimes(1);
  });
});
