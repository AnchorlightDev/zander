/**
 * lib/webstore/stripeShapes.mjs
 *
 * Reads fields Stripe moved in API version 2025-03-31.basil. The webhook
 * endpoint and our own API calls can be on different versions, so each reader
 * accepts both the old and the new place. No imports, so it is unit-testable.
 */

/** The id of a Stripe reference, which is a string or, when expanded, an object. */
export function stripeId(ref) {
  return (typeof ref === "string" ? ref : ref?.id) || null;
}

/** The subscription an invoice bills, or null for a one-off invoice. */
export function invoiceSubscriptionId(invoice) {
  return stripeId(invoice?.parent?.subscription_details?.subscription) || stripeId(invoice?.subscription);
}

/** The current billing period (unix seconds). Our subscriptions have one item each. */
export function subscriptionPeriod(stripeSub) {
  const source = stripeSub?.items?.data?.[0]?.current_period_end ? stripeSub.items.data[0] : stripeSub;
  return { start: source?.current_period_start ?? null, end: source?.current_period_end ?? null };
}
