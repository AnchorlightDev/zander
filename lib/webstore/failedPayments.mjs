/**
 * lib/webstore/failedPayments.mjs
 *
 * What happens when a subscription renewal cannot be charged: the wording of
 * the email, and ending the subscription in Stripe. No database import, so it
 * is unit-testable.
 */

import { stripeRequest } from "./stripeAdmin.mjs";

/** Failed attempts on one renewal before the subscription is cancelled. */
export const MAX_FAILED_PAYMENTS = 3;

/** Marks a cancellation as ours in Stripe, so staff are not told about it twice. */
export const CANCELLED_FOR_FAILED_PAYMENTS = `Cancelled after ${MAX_FAILED_PAYMENTS} failed payments`;

/**
 * End a subscription in Stripe so the card is never tried again, and void its
 * unpaid invoice so an old email link cannot charge for a rank that has gone.
 *
 * Safe to repeat: a webhook retry may find it already cancelled.
 */
export async function cancelUnpaidSubscription(subscriptionId, invoiceId) {
  const path = `subscriptions/${encodeURIComponent(subscriptionId)}`;
  try {
    await stripeRequest("DELETE", path, { cancellation_details: { comment: CANCELLED_FOR_FAILED_PAYMENTS } });
  } catch (error) {
    const current = await stripeRequest("GET", path).catch(() => null);
    if (current?.status !== "canceled") throw error;
  }

  try {
    await stripeRequest("POST", `invoices/${encodeURIComponent(invoiceId)}/void`);
  } catch (error) {
    console.error(`[webstore] could not void invoice ${invoiceId}:`, error.message);
  }
}

/** Template data for the failed payment email. */
export function failedPaymentEmail({ invoice, attempt, cancelled }) {
  const next = Number(invoice.next_payment_attempt);
  return {
    attempt,
    maxAttempts: MAX_FAILED_PAYMENTS,
    cancelled,
    payUrl: cancelled ? null : invoice.hosted_invoice_url || null,
    nextAttempt:
      !cancelled && next
        ? new Date(next * 1000).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
        : null,
  };
}
