import { describe, expect, it } from "vitest";
import { invoiceSubscriptionId, stripeId, subscriptionPeriod } from "../../lib/webstore/stripeShapes.mjs";

describe("Stripe fields that moved in 2025-03-31.basil", () => {
  it("finds an invoice's subscription in the new and old places", () => {
    expect(invoiceSubscriptionId({ parent: { subscription_details: { subscription: "sub_1" } } })).toBe("sub_1");
    expect(invoiceSubscriptionId({ parent: { subscription_details: { subscription: { id: "sub_2" } } } })).toBe("sub_2");
    expect(invoiceSubscriptionId({ subscription: "sub_3" })).toBe("sub_3");
    expect(invoiceSubscriptionId({ subscription: { id: "sub_4" } })).toBe("sub_4");
  });

  it("returns null for an invoice that is not for a subscription", () => {
    expect(invoiceSubscriptionId({ parent: null })).toBeNull();
    expect(invoiceSubscriptionId({ parent: { type: "quote_details", subscription_details: null } })).toBeNull();
    expect(invoiceSubscriptionId(null)).toBeNull();
  });

  it("reads the billing period from the item, else the subscription", () => {
    expect(subscriptionPeriod({ items: { data: [{ current_period_start: 1, current_period_end: 2 }] } })).toEqual({ start: 1, end: 2 });
    expect(subscriptionPeriod({ current_period_start: 3, current_period_end: 4, items: { data: [{ id: "si_1" }] } })).toEqual({ start: 3, end: 4 });
    expect(subscriptionPeriod(null)).toEqual({ start: null, end: null });
  });

  it("reads an id from a string or an expanded object", () => {
    expect(stripeId("in_1")).toBe("in_1");
    expect(stripeId({ id: "in_2" })).toBe("in_2");
    expect(stripeId(undefined)).toBeNull();
  });
});
