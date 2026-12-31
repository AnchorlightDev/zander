/**
 * webstoreController.js
 *
 * All database and business logic for the Webstore module.
 *
 * Fulfillment uses the executorTasks system so LuckPerms/console commands run
 * on the Minecraft server regardless of whether the player is online at the
 * time of purchase.
 *
 * Tables used:
 *   webstorePurchases       — one row per Stripe checkout session / order
 *   webstoreSubscriptions   — active subscription lifecycle tracking
 *   webstoreWebhookEvents   — idempotency log for Stripe webhook events
 *   webstoreStripeCommands  — maps Stripe price IDs to commands (Minecraft or Discord role)
 *   webstoreCommandRuns     — individual command execution records
 *   webstoreTransactions    — audit ledger for all completed payments
 *
 * Command templates support the following placeholders:
 *   {{ username }}          — recipient Minecraft username
 *   {{ uuid }}              - recipient Minecraft UUID (empty if they have no
 *                             account). `lp user {{ username }} ...` commands
 *                             are sent with the UUID automatically.
 *   {{ purchaserUsername }} — purchaser Minecraft username, or "Anonymous"
 *                             for an anonymous gift
 *   {{ purchaserUsernameReal }} — purchaser Minecraft username, always real
 *                             (use only in staff-facing commands)
 *   {{ purchaseId }}        — internal purchase ID (for auditing)
 *   {{ itemSlug }}          — Stripe price ID / item slug
 *   {{ purchaseType }}      — 'one_time' or 'subscription'
 *   {{ isGift }}            — 'true' or 'false'
 */

import db, { withPoolTransaction } from "./databaseController.js";
import fetch from "node-fetch";
import { publicGifterName } from "../lib/webstore/giftPrivacy.mjs";
import { planStripeCategorySync } from "../lib/webstore/stripeCategorySync.mjs";
import { ensureCategoriesForStripeKeys } from "./webstoreCategoryController.js";
import { getAllItemSettings, setStripeCategory } from "./webstoreItemSettingsController.js";
import { planDeferredRoleRuns } from "../lib/webstore/deferredRoles.mjs";
import {
  isPrintifyConfigured,
  calculateShipping as printifyCalculateShipping,
  createOrder as printifyCreateOrder,
  sendToProduction as printifySendToProduction,
  SHIPPING_METHOD,
  PrintifyError,
} from "../lib/printify/client.mjs";

// ---------------------------------------------------------------------------
// Internal DB helper
// ---------------------------------------------------------------------------

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, results) => {
      if (error) return reject(error);
      return resolve(results);
    });
  });
}

// ---------------------------------------------------------------------------
// Stripe API helpers
// ---------------------------------------------------------------------------

/**
 * Fetch all active Stripe prices with expanded product data.
 * Uses cursor pagination to handle large catalogs.
 */
const STRIPE_CATALOG_TTL_MS = 60_000;
const STRIPE_FETCH_TIMEOUT_MS = 10_000;
let stripeCatalogCache = { expiresAt: 0, promise: null };

/** Drop the cached catalogue, e.g. after a dashboard save. */
export function invalidateStripeCatalogCache() {
  stripeCatalogCache = { expiresAt: 0, promise: null };
}

export async function fetchStripePrices() {
  // Every public /webstore and /ranks view used to crawl the whole Stripe
  // price list live; one slow Stripe response stalled the page and a burst of
  // visitors hit Stripe's rate limit, which then broke webhook fulfilment too.
  const now = Date.now();
  if (stripeCatalogCache.promise && now < stripeCatalogCache.expiresAt) {
    return stripeCatalogCache.promise;
  }
  const promise = fetchStripePricesUncached().catch((error) => {
    invalidateStripeCatalogCache();
    throw error;
  });
  stripeCatalogCache = { expiresAt: now + STRIPE_CATALOG_TTL_MS, promise };
  return promise;
}

async function fetchStripePricesUncached() {
  const apiKey = process.env.STRIPE_SECRET_KEY;
  if (!apiKey) throw new Error("STRIPE_SECRET_KEY is not configured");

  const prices = [];
  let startingAfter = null;
  let hasMore = true;

  while (hasMore) {
    const params = new URLSearchParams({ limit: "100", active: "true" });
    params.append("expand[]", "data.product");
    if (startingAfter) params.append("starting_after", startingAfter);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STRIPE_FETCH_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(`https://api.stripe.com/v1/prices?${params}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Stripe API error ${response.status}: ${text}`);
    }

    const data = await response.json();
    prices.push(...(data.data || []));
    hasMore = Boolean(data.has_more);
    startingAfter = data.data?.length ? data.data[data.data.length - 1].id : null;
  }

  return prices;
}

/**
 * Resolve the best price amount for a requested currency, falling back to the
 * price's default currency when the preferred one is not available.
 */
export function resolveStripePriceAmount(price, preferredCurrency) {
  if (preferredCurrency) {
    const key = preferredCurrency.toLowerCase();
    const opt = price.currency_options?.[key];
    if (opt?.unit_amount) return { amount: opt.unit_amount, currency: key };
  }
  return { amount: price.unit_amount || 0, currency: price.currency || "usd" };
}

/**
 * Fetch a single Stripe subscription object.
 * Returns null on failure so callers can proceed without period data.
 */
export async function fetchStripeSubscription(subscriptionId) {
  const apiKey = process.env.STRIPE_SECRET_KEY;
  if (!apiKey || !subscriptionId) return null;

  try {
    const response = await fetch(
      `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      { headers: { Authorization: `Bearer ${apiKey}` } }
    );
    if (!response.ok) return null;
    return response.json();
  } catch {
    return null;
  }
}

/**
 * GET a Stripe object (e.g. "invoices/in_123"). Throws on failure so a webhook
 * that needs it is retried rather than silently skipping work.
 */
async function fetchStripeObject(path, headers = {}) {
  const apiKey = process.env.STRIPE_SECRET_KEY;
  if (!apiKey) throw new Error("STRIPE_SECRET_KEY is not configured");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STRIPE_FETCH_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`https://api.stripe.com/v1/${path}`, {
      headers: { Authorization: `Bearer ${apiKey}`, ...headers },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Stripe API error ${response.status}: ${text}`);
  }
  return response.json();
}

export async function fetchStripeInvoice(invoiceId) {
  return fetchStripeObject(`invoices/${encodeURIComponent(invoiceId)}`);
}

/**
 * The invoice a payment intent paid, or null when it was not for an invoice.
 * The version is pinned because this endpoint only exists from 2025-03-31.basil.
 */
export async function fetchInvoiceIdForPaymentIntent(paymentIntentId) {
  const params = new URLSearchParams({
    "payment[type]": "payment_intent",
    "payment[payment_intent]": paymentIntentId,
    limit: "1",
  });
  const list = await fetchStripeObject(`invoice_payments?${params}`, { "Stripe-Version": "2025-12-15.clover" });
  const invoice = list?.data?.[0]?.invoice;
  return (typeof invoice === "string" ? invoice : invoice?.id) || null;
}

export async function fetchStripeCharge(chargeId) {
  return fetchStripeObject(`charges/${encodeURIComponent(chargeId)}`);
}

/**
 * Create a Stripe Checkout session and return the session object.
 */
export async function createStripeCheckoutSession({
  item,
  userId,
  recipientMinecraftUsername,
  purchaserMinecraftUsername,
  isGift,
  isAnonymous = false,
  // Physical (Printify) orders pass a pre-calculated shipping cost. Stripe's
  // hosted Checkout cannot price shipping from the address the buyer types on
  // Stripe's page, so we quote it ourselves beforehand and add it here as a
  // single fixed shipping line in the same currency as the item.
  shippingCents = null,
  shippingCurrency = null,
  shippingLabel = "Shipping",
}) {
  const apiKey = process.env.STRIPE_SECRET_KEY;
  if (!apiKey) throw new Error("STRIPE_SECRET_KEY is not configured");

  const mode = item.purchaseType === "subscription" ? "subscription" : "payment";

  const body = new URLSearchParams();
  body.append("mode", mode);
  body.append("line_items[0][price]", item.stripePriceId);
  body.append("line_items[0][quantity]", "1");
  body.append(
    "success_url",
    `${process.env.siteAddress}/webstore/thank-you?session_id={CHECKOUT_SESSION_ID}`
  );
  body.append("cancel_url", `${process.env.siteAddress}/webstore?canceled=1`);
  body.append("client_reference_id", String(userId));
  // Store metadata so the webhook can retrieve context without another API call
  body.append("metadata[itemSlug]", item.slug);
  body.append("metadata[userId]", String(userId));
  body.append("metadata[recipientUsername]", recipientMinecraftUsername);
  body.append("metadata[purchaserUsername]", purchaserMinecraftUsername);
  body.append("metadata[isGift]", isGift ? "true" : "false");
  body.append("metadata[isAnonymous]", isGift && isAnonymous ? "true" : "false");
  body.append("metadata[fulfillmentType]", item.fulfillmentType === "printify" ? "printify" : "digital");

  const paymentDescription = isGift
    ? `${item.displayName} - purchased by ${purchaserMinecraftUsername} for ${recipientMinecraftUsername}`
    : `${item.displayName} - ${recipientMinecraftUsername}`;

  if (mode === "payment") {
    body.append("payment_intent_data[description]", paymentDescription);
    body.append("payment_intent_data[metadata][username]", recipientMinecraftUsername);
    body.append("payment_intent_data[metadata][purchaser]", purchaserMinecraftUsername);
    body.append("payment_intent_data[metadata][userId]", String(userId));
  } else {
    body.append("subscription_data[description]", paymentDescription);
    body.append("subscription_data[metadata][username]", recipientMinecraftUsername);
    body.append("subscription_data[metadata][purchaser]", purchaserMinecraftUsername);
    body.append("subscription_data[metadata][userId]", String(userId));
  }

  // Physical order: add the pre-quoted shipping as a fixed-amount shipping
  // option (auto-selected, as it is the only one). Currency must match the
  // session currency, so callers pass the item's own currency here.
  if (Number.isInteger(shippingCents) && shippingCents >= 0) {
    body.append("shipping_options[0][shipping_rate_data][type]", "fixed_amount");
    body.append("shipping_options[0][shipping_rate_data][fixed_amount][amount]", String(shippingCents));
    body.append(
      "shipping_options[0][shipping_rate_data][fixed_amount][currency]",
      (shippingCurrency || item.currency || "usd").toLowerCase()
    );
    body.append("shipping_options[0][shipping_rate_data][display_name]", shippingLabel || "Shipping");
  }

  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Stripe checkout session error ${response.status}: ${text}`);
  }

  return response.json();
}

// ---------------------------------------------------------------------------
// Locale / currency helpers
// ---------------------------------------------------------------------------

const REGION_TO_CURRENCY = {
  AU: "aud", US: "usd", GB: "gbp", CA: "cad", NZ: "nzd",
  EU: "eur", DE: "eur", FR: "eur", NL: "eur", IT: "eur", ES: "eur",
  AT: "eur", BE: "eur", FI: "eur", GR: "eur", IE: "eur", PT: "eur",
};

export function preferredCurrencyFromLocale(locale) {
  if (!locale) return null;
  const region = locale.split(/[-_]/)[1]?.toUpperCase();
  return region ? (REGION_TO_CURRENCY[region] || null) : null;
}

/**
 * Format an amount in the smallest currency unit (e.g. cents) as a localised
 * currency string.  Handles zero-decimal currencies correctly.
 */
export function formatPrice(priceCents, currency, locale = "en-US") {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: (currency || "usd").toUpperCase(),
    minimumFractionDigits: 2,
  }).format((Number(priceCents) || 0) / 100);
}

/**
 * Interpolate {{ placeholder }} tokens in a command template string.
 * Unknown tokens are left as empty strings.
 */
/** Escape regex metacharacters so a placeholder name is matched literally. */
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strip anything from an interpolated value that could change a command's
 * shape. Whitespace is the one that matters: a value containing a space
 * becomes two arguments, which can silently retarget a command such as
 * `lp user {{username}} parent add vip`.
 */
export function sanitiseCommandValue(value) {
  return String(value).replace(/[^A-Za-z0-9_.:@#-]/g, "");
}

export function resolveCommandTemplate(template, metadata) {
  if (typeof template !== "string") return "";
  if (!metadata) return template;

  // The output of this function is dispatched as a console command on a game
  // server (StoreCommandService in zander-addon), so substitution is hardened
  // even though every current caller already validates its inputs:
  //
  //   - the key is escaped before becoming a regex, so a placeholder
  //     containing regex syntax cannot throw or backtrack pathologically
  //   - the value is applied via a replacer function, so "$&", "$1" and
  //     friends are inserted literally rather than expanded by
  //     String.prototype.replace
  //   - values are restricted to characters valid in a command argument, so a
  //     value can never introduce a new argument or flag
  //
  // Today the only user-supplied value is a Minecraft username already
  // constrained to /^[A-Za-z0-9_]{1,16}$/ at checkout. This keeps the
  // guarantee inside the function rather than resting on its callers.
  return Object.entries(metadata).reduce((cmd, [key, value]) => {
    const raw = value === null || value === undefined ? "" : String(value);
    const replacement = sanitiseCommandValue(raw);
    const pattern = new RegExp(`{{\\s*${escapeRegExp(key)}\\s*}}`, "gi");
    return cmd.replace(pattern, () => replacement);
  }, template);
}

// ---------------------------------------------------------------------------
// Product / command catalogue
// ---------------------------------------------------------------------------

/**
 * Return all active Stripe items enriched with their command templates from
 * the webstoreStripeCommands table.  Prices are optionally converted to a
 * preferred currency.
 */
export async function getWebstoreItems(preferredCurrency = null) {
  const prices = await fetchStripePrices();

  const unexpanded = prices.filter((p) => typeof p.product === "string");
  if (unexpanded.length > 0) {
    console.warn(`[webstore] ${unexpanded.length} price(s) have an unexpanded product reference — they will be excluded from the storefront`);
  }

  const items = prices
    .filter((p) => p.active && typeof p.product === "object" && p.product?.active)
    .map((p) => {
      const { amount, currency } = resolveStripePriceAmount(p, preferredCurrency);
      const sortKey =
        typeof p.product?.metadata?.sortOrder === "string"
          ? Number(p.product.metadata.sortOrder) || 0
          : 0;
      // Stripe has no native categories; a product opts into one by setting
      // `metadata.category`. The storefront seeds a local category from this
      // (see lib/webstore/stripeCategorySync).
      const stripeCategory =
        typeof p.product?.metadata?.category === "string" && p.product.metadata.category.trim()
          ? p.product.metadata.category.trim()
          : null;
      // Physical (Printify) fulfilment opts in through product metadata, the
      // same way categories do. An item is physical only when it is explicitly
      // flagged AND carries both Printify ids — an incomplete mapping is a
      // misconfiguration we must not take money for (see isPhysicalItem below).
      const meta = p.product?.metadata || {};
      const printifyProductId =
        typeof meta.printify_product_id === "string" && meta.printify_product_id.trim()
          ? meta.printify_product_id.trim()
          : null;
      const printifyVariantId = Number.parseInt(meta.printify_variant_id, 10);
      const printifyQty = Number.parseInt(meta.printify_quantity, 10);
      const isPrintify =
        String(meta.fulfillment || "").toLowerCase() === "printify" &&
        printifyProductId &&
        Number.isInteger(printifyVariantId) &&
        printifyVariantId > 0;
      const printify = isPrintify
        ? {
            productId: printifyProductId,
            variantId: printifyVariantId,
            quantity: Number.isInteger(printifyQty) && printifyQty > 0 ? printifyQty : 1,
          }
        : null;
      // Gifting: on by default, opt out per product with metadata.giftable set
      // to a falsy word. Physical items are never giftable (they ship to the
      // address entered at checkout, not to a Minecraft username).
      const giftableMeta = !["false", "no", "0", "off"].includes(
        String(meta.giftable ?? "").trim().toLowerCase()
      );
      const giftable = giftableMeta && !isPrintify;
      // Per-account purchase cap: metadata.purchase_limit = N limits how many
      // times one account can buy this item. Absent / <= 0 means unlimited.
      const parsedLimit = Number.parseInt(meta.purchase_limit, 10);
      const purchaseLimit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? parsedLimit : null;
      const purchaseLimitGroup =
        typeof meta.purchase_limit_group === "string" && meta.purchase_limit_group.trim()
          ? meta.purchase_limit_group.trim()
          : null;
      const variantGroup =
        typeof meta.variant_group === "string" && meta.variant_group.trim()
          ? meta.variant_group.trim()
          : null;
      const variantLabel =
        typeof meta.variant_label === "string" && meta.variant_label.trim()
          ? meta.variant_label.trim()
          : null;
      return {
        slug: p.id,
        stripePriceId: p.id,
        stripeProductId: p.product?.id || null,
        displayName: p.product?.name || p.nickname || p.id,
        description: p.product?.description || "",
        imageUrl: p.product?.images?.[0] || null,
        images: Array.isArray(p.product?.images) && p.product.images.length ? p.product.images : [],
        priceCents: amount,
        currency,
        purchaseType: p.type === "recurring" || p.recurring ? "subscription" : "one_time",
        subscriptionInterval: p.recurring?.interval || null,
        subscriptionIntervalCount: p.recurring?.interval_count || null,
        fulfillmentType: isPrintify ? "printify" : "digital",
        printify,
        giftable,
        purchaseLimit,
        purchaseLimitGroup,
        variantGroup,
        variantLabel,
        sortKey,
        stripeCategory,
      };
    })
    .sort((a, b) => a.sortKey - b.sortKey || a.displayName.localeCompare(b.displayName));

  if (!items.length) return [];

  // Attach command entries from DB — each entry is { commandTemplate, commandType }
  const priceIds = items.map((i) => i.stripePriceId);
  const placeholders = priceIds.map(() => "?").join(",");
  const commands = await query(
    `SELECT stripePriceId, action, commandTemplate, commandType, serverSlug
     FROM webstoreStripeCommands
     WHERE stripePriceId IN (${placeholders})
     ORDER BY action ASC, sortOrder ASC, commandId ASC`,
    priceIds
  );

  const grantByPrice = {};
  const revokeByPrice = {};
  for (const cmd of commands) {
    const entry = { commandTemplate: cmd.commandTemplate, commandType: cmd.commandType || "minecraft", serverSlug: cmd.serverSlug || null };
    if (cmd.action === "revoke") {
      (revokeByPrice[cmd.stripePriceId] = revokeByPrice[cmd.stripePriceId] || []).push(entry);
    } else {
      (grantByPrice[cmd.stripePriceId] = grantByPrice[cmd.stripePriceId] || []).push(entry);
    }
  }

  return items.map((item) => ({
    ...item,
    grantCommands: grantByPrice[item.stripePriceId] || [],
    revokeCommands: revokeByPrice[item.stripePriceId] || [],
  }));
}

/**
 * Seed storefront categories from Stripe product metadata.
 *
 * For each product carrying `metadata.category`, make sure a matching local
 * category exists and point the product at it -- unless an admin has already
 * categorised it in the dashboard, which always wins. Runs through the existing
 * webstoreItemSettings.categoryId plumbing, so grouping, counts, the delete
 * guard and visibility all keep working unchanged.
 *
 * Read-mostly: it only writes the handful of products whose category actually
 * needs to change, so a storefront in a steady state issues no writes. Called
 * on the way into the storefront and its dashboard; safe to run concurrently
 * (every write is an idempotent upsert).
 *
 * @param {Array<object>} items  from getWebstoreItems()
 * @returns {Promise<number>} how many products were (re)assigned
 */
export async function syncStripeStorefrontCategories(items) {
  const list = Array.isArray(items) ? items : [];
  const keyToCategoryId = await ensureCategoriesForStripeKeys(
    list.map((i) => i.stripeCategory).filter(Boolean)
  );

  const settings = await getAllItemSettings();
  const settingsByPrice = new Map(settings.map((s) => [String(s.stripePriceId), s]));

  const changes = planStripeCategorySync(list, settingsByPrice, keyToCategoryId);
  for (const change of changes) {
    await setStripeCategory(change.stripePriceId, change.categoryId);
  }
  return changes.length;
}

/** Find a single webstore item by its slug (= Stripe price ID). */
export async function findWebstoreItem(slug) {
  const items = await getWebstoreItems();
  return items.find((i) => i.slug === slug) || null;
}

/**
 * Fetch grant and revoke command templates for a Stripe price ID directly from
 * the DB (no Stripe API call).  Used during subscription renewal and revocation
 * where only the price ID is known.
 */
export async function getCommandsByPriceId(stripePriceId) {
  const rows = await query(
    `SELECT action, commandTemplate, commandType, serverSlug
     FROM webstoreStripeCommands
     WHERE stripePriceId = ?
     ORDER BY action ASC, sortOrder ASC, commandId ASC`,
    [stripePriceId]
  );
  const toEntry = (r) => ({ commandTemplate: r.commandTemplate, commandType: r.commandType || "minecraft", serverSlug: r.serverSlug || null });
  return {
    grantCommands: rows.filter((r) => r.action === "grant").map(toEntry),
    revokeCommands: rows.filter((r) => r.action === "revoke").map(toEntry),
  };
}

// ---------------------------------------------------------------------------
// Purchase records
// ---------------------------------------------------------------------------

/**
 * Insert a pending purchase record when the user is redirected to Stripe.
 * Returns the new purchaseId.
 */
export async function createPendingPurchase({
  userId,
  item,
  purchaserMinecraftUsername,
  recipientMinecraftUsername,
  stripeSessionId,
  isGift,
  isAnonymous = false,
  // Physical orders only: fulfilment type, the shipping-address snapshot taken
  // at checkout, and the shipping we quoted. Null/undefined for digital items,
  // which keep the exact pre-Printify behaviour.
  fulfillmentType = "digital",
  shippingAddress = null,
  shippingCents = null,
}) {
  const addr = shippingAddress || {};
  const result = await query(
    `INSERT INTO webstorePurchases
       (userId, itemSlug, itemName, purchaseType, fulfillmentType,
        purchaserMinecraftUsername, recipientMinecraftUsername,
        stripeSessionId, amountCents, currency, isGift, isAnonymous,
        shipName, shipEmail, shipPhone, shipAddress1, shipAddress2,
        shipCity, shipRegion, shipZip, shipCountry, shippingCents)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      item.slug,
      item.displayName,
      item.purchaseType,
      fulfillmentType === "printify" ? "printify" : "digital",
      purchaserMinecraftUsername,
      recipientMinecraftUsername,
      stripeSessionId,
      item.priceCents,
      item.currency,
      isGift ? 1 : 0,
      isGift && isAnonymous ? 1 : 0,
      addr.name || null,
      addr.email || null,
      addr.phone || null,
      addr.address1 || null,
      addr.address2 || null,
      addr.city || null,
      addr.region || null,
      addr.zip || null,
      addr.country ? String(addr.country).toUpperCase() : null,
      Number.isInteger(shippingCents) ? shippingCents : null,
    ]
  );
  return result.insertId;
}

export async function getPurchaseBySessionId(stripeSessionId) {
  const rows = await query(
    "SELECT * FROM webstorePurchases WHERE stripeSessionId = ? LIMIT 1",
    [stripeSessionId]
  );
  return rows[0] || null;
}

export async function getPurchaseById(purchaseId) {
  const rows = await query(
    "SELECT * FROM webstorePurchases WHERE purchaseId = ? LIMIT 1",
    [purchaseId]
  );
  return rows[0] || null;
}

export async function getPurchaseByPrintifyOrderId(printifyOrderId) {
  if (!printifyOrderId) return null;
  const rows = await query(
    "SELECT * FROM webstorePurchases WHERE printifyOrderId = ? LIMIT 1",
    [String(printifyOrderId)]
  );
  return rows[0] || null;
}

export async function getPurchaseByPaymentIntentId(paymentIntentId) {
  if (!paymentIntentId) return null;
  const rows = await query(
    "SELECT * FROM webstorePurchases WHERE stripePaymentIntentId = ? LIMIT 1",
    [paymentIntentId]
  );
  return rows[0] || null;
}

/**
 * How many times a user has already bought a given item, counting only
 * completed purchases (paid or fulfilled). Used to enforce a per-account
 * purchase cap (metadata.purchase_limit). The user is counted as the
 * purchaser, so gifts they bought count toward their own cap.
 */
export async function countUserItemPurchases(userId, itemSlug) {
  if (!userId || !itemSlug) return 0;
  const slugs = Array.isArray(itemSlug) ? itemSlug : [itemSlug];
  if (!slugs.length) return 0;
  const placeholders = slugs.map(() => "?").join(",");
  const rows = await query(
    `SELECT COUNT(*) AS total
       FROM webstorePurchases
      WHERE userId = ? AND itemSlug IN (${placeholders})
        AND status IN ('paid', 'fulfilled')`,
    [userId, ...slugs]
  );
  return Number(rows[0]?.total || 0);
}

/**
 * Close the buyer's other open checkouts for a limited item, so opening several
 * checkout tabs before paying cannot buy past the limit: only the newest
 * checkout can still be paid. A closed checkout's purchase is marked failed.
 *
 * @returns {Promise<number>} checkouts Stripe would not close (already paid, the
 *   webhook is on its way); the caller counts these toward the limit.
 * @throws when Stripe cannot be reached
 */
export async function expireOpenCheckouts(userId, itemSlug) {
  if (!userId || !itemSlug) return 0;
  const slugs = Array.isArray(itemSlug) ? itemSlug : [itemSlug];
  if (!slugs.length) return 0;
  const placeholders = slugs.map(() => "?").join(",");
  // Stripe closes a checkout by itself after 24 hours.
  const rows = await query(
    `SELECT purchaseId, stripeSessionId
       FROM webstorePurchases
      WHERE userId = ? AND itemSlug IN (${placeholders})
        AND status = 'pending' AND createdAt > NOW() - INTERVAL 1 DAY`,
    [userId, ...slugs]
  );

  let stillOpen = 0;
  for (const row of rows) {
    const response = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(row.stripeSessionId)}/expire`,
      { method: "POST", headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}` } }
    );
    if (response.ok) {
      await query(
        "UPDATE webstorePurchases SET status = 'failed', updatedAt = NOW() WHERE purchaseId = ? AND status = 'pending'",
        [row.purchaseId]
      );
    } else if (response.status >= 500) {
      throw new Error(`Stripe checkout expire error ${response.status}`);
    } else {
      // Stripe only refuses a checkout that is no longer open.
      stillOpen += 1;
    }
  }
  return stillOpen;
}

/**
 * Update Stripe identifiers on a purchase and transition its status.
 * amountCents/currency, when given, replace the catalogue price captured at
 * checkout with what Stripe actually charged (currency_options, discounts, tax).
 */
export async function updatePurchasePayment({
  purchaseId,
  status,
  paymentIntentId,
  subscriptionId,
  customerId,
  amountCents = null,
  currency = null,
}) {
  return query(
    `UPDATE webstorePurchases
     SET status = ?, stripePaymentIntentId = ?,
         stripeSubscriptionId = ?, stripeCustomerId = ?,
         amountCents = COALESCE(?, amountCents), currency = COALESCE(?, currency),
         updatedAt = NOW()
     WHERE purchaseId = ?`,
    [
      status,
      paymentIntentId || null,
      subscriptionId || null,
      customerId || null,
      Number.isInteger(amountCents) ? amountCents : null,
      currency || null,
      purchaseId,
    ]
  );
}

/** Number of command runs (any status) already recorded for a purchase and action. */
export async function countPurchaseCommandRuns(purchaseId, action) {
  const rows = await query(
    "SELECT COUNT(*) AS total FROM webstoreCommandRuns WHERE purchaseId = ? AND action = ?",
    [purchaseId, action]
  );
  return Number(rows[0]?.total || 0);
}

export async function updatePurchaseStatus(purchaseId, status) {
  return query(
    "UPDATE webstorePurchases SET status = ?, updatedAt = NOW() WHERE purchaseId = ?",
    [status, purchaseId]
  );
}

/**
 * Return paginated purchase history for a given user, newest first.
 */
/**
 * Move a purchase from 'paid' to its final status once its commands finish.
 * Does nothing if it left 'paid' in the meantime (refunded, say), so a late
 * roll-up cannot overwrite a refund.
 */
export async function settlePaidPurchase(purchaseId, status) {
  return query(
    "UPDATE webstorePurchases SET status = ?, updatedAt = NOW() WHERE purchaseId = ? AND status = 'paid'",
    [status, purchaseId]
  );
}

export async function getPurchaseHistory(userId, limit = 20, offset = 0) {
  return query(
    `SELECT purchaseId, itemName, purchaseType, recipientMinecraftUsername,
            purchaserMinecraftUsername, amountCents, currency, isGift,
            isAnonymous, status, createdAt
     FROM webstorePurchases
     WHERE userId = ?
     ORDER BY createdAt DESC
     LIMIT ? OFFSET ?`,
    [userId, limit, offset]
  );
}

export async function getPurchaseHistoryCount(userId) {
  const rows = await query(
    "SELECT COUNT(*) AS total FROM webstorePurchases WHERE userId = ?",
    [userId]
  );
  return Number(rows[0]?.total || 0);
}

/**
 * Return paginated gifts received by a Minecraft username from other players,
 * newest first.  Excludes self-purchases (isGift = 1 ensures it's a real gift).
 */
export async function getReceivedGifts(minecraftUsername, limit = 20, offset = 0) {
  return query(
    `SELECT purchaseId, itemName, purchaseType, purchaserMinecraftUsername,
            isAnonymous, amountCents, currency, status, createdAt
     FROM webstorePurchases
     WHERE recipientMinecraftUsername = ? AND isGift = 1
     ORDER BY createdAt DESC
     LIMIT ? OFFSET ?`,
    [minecraftUsername, limit, offset]
  ).then((rows) =>
    // Recipients never see who sent an anonymous gift.
    rows.map(({ purchaserMinecraftUsername, ...rest }) => ({
      ...rest,
      fromUsername: publicGifterName({ purchaserMinecraftUsername, isAnonymous: rest.isAnonymous }),
    }))
  );
}

export async function getReceivedGiftsCount(minecraftUsername) {
  const rows = await query(
    "SELECT COUNT(*) AS total FROM webstorePurchases WHERE recipientMinecraftUsername = ? AND isGift = 1",
    [minecraftUsername]
  );
  return Number(rows[0]?.total || 0);
}

// ---------------------------------------------------------------------------
// Subscriptions
// ---------------------------------------------------------------------------

/**
 * Create or update a subscription record.  Uses INSERT … ON DUPLICATE KEY
 * UPDATE so it is safe to call on renewal events.
 */
export async function upsertSubscription({
  purchaseId,
  stripeSubscriptionId,
  stripeCustomerId,
  stripePriceId,
  recipientMinecraftUsername,
  purchaserMinecraftUsername,
  purchaserUserId,
  isAnonymous = 0,
  status,
  currentPeriodStart,
  currentPeriodEnd,
  cancelAtPeriodEnd,
  lastStripeEventAt = null,
}) {
  // isAnonymous is only written on insert: it is fixed at checkout and a
  // renewal event must never flip it.
  return query(
    `INSERT INTO webstoreSubscriptions
       (purchaseId, stripeSubscriptionId, stripeCustomerId, stripePriceId,
        recipientMinecraftUsername, purchaserMinecraftUsername, purchaserUserId,
        isAnonymous, status, currentPeriodStart, currentPeriodEnd, cancelAtPeriodEnd,
        lastStripeEventAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       status             = VALUES(status),
       currentPeriodStart = VALUES(currentPeriodStart),
       currentPeriodEnd   = VALUES(currentPeriodEnd),
       cancelAtPeriodEnd  = VALUES(cancelAtPeriodEnd),
       stripeCustomerId   = VALUES(stripeCustomerId),
       lastStripeEventAt  = COALESCE(VALUES(lastStripeEventAt), lastStripeEventAt),
       updatedAt          = NOW()`,
    [
      purchaseId,
      stripeSubscriptionId,
      stripeCustomerId || null,
      stripePriceId,
      recipientMinecraftUsername,
      purchaserMinecraftUsername,
      purchaserUserId,
      Number(isAnonymous) === 1 ? 1 : 0,
      status,
      currentPeriodStart ? new Date(currentPeriodStart * 1000) : null,
      currentPeriodEnd ? new Date(currentPeriodEnd * 1000) : null,
      cancelAtPeriodEnd ? 1 : 0,
      Number.isInteger(Number(lastStripeEventAt)) && lastStripeEventAt !== null ? Number(lastStripeEventAt) : null,
    ]
  );
}

export async function getSubscriptionByStripeId(stripeSubscriptionId) {
  const rows = await query(
    "SELECT * FROM webstoreSubscriptions WHERE stripeSubscriptionId = ? LIMIT 1",
    [stripeSubscriptionId]
  );
  return rows[0] || null;
}

export async function updateSubscriptionStatus(stripeSubscriptionId, status, cancelledAt = null) {
  return query(
    `UPDATE webstoreSubscriptions
     SET status = ?, cancelledAt = ?, updatedAt = NOW()
     WHERE stripeSubscriptionId = ?`,
    [status, cancelledAt, stripeSubscriptionId]
  );
}

/**
 * Live subscriptions a user can see on their purchase history: ones they pay
 * for, plus ones gifted to their Minecraft username.  Only statuses that are
 * still running (or recoverable) are returned; ended subscriptions are already
 * visible as rows in the purchase list.
 *
 * stripeCustomerId is deliberately not selected -- the view never needs it,
 * and the billing portal looks it up again server-side with an ownership check.
 */
export async function getUserSubscriptions(userId, minecraftUsername = null) {
  return query(
    `SELECT s.subscriptionId, s.status, s.recipientMinecraftUsername,
            s.purchaserMinecraftUsername, s.purchaserUserId, s.isAnonymous,
            s.currentPeriodEnd, s.cancelAtPeriodEnd, s.createdAt,
            (s.stripeCustomerId IS NOT NULL) AS hasBillingCustomer,
            p.itemName, p.amountCents, p.currency
     FROM webstoreSubscriptions s
     JOIN webstorePurchases p ON p.purchaseId = s.purchaseId
     WHERE s.status IN ('active', 'past_due', 'unpaid')
       AND (s.purchaserUserId = ? OR s.recipientMinecraftUsername = ?)
     ORDER BY FIELD(s.status, 'past_due', 'unpaid', 'active'), s.currentPeriodEnd ASC`,
    [userId, minecraftUsername || ""]
  );
}

/**
 * Resolve the Stripe customer behind a subscription, but only if the given
 * user is the one paying for it.  Recipients of a gift cannot open the
 * purchaser's billing portal.
 */
export async function getBillingCustomerForPurchaser(userId, subscriptionId) {
  const rows = await query(
    `SELECT stripeCustomerId FROM webstoreSubscriptions
     WHERE subscriptionId = ? AND purchaserUserId = ? AND stripeCustomerId IS NOT NULL
     LIMIT 1`,
    [subscriptionId, userId]
  );
  return rows[0]?.stripeCustomerId || null;
}

/**
 * Create a Stripe Billing Portal session so a purchaser can update their card
 * or cancel.  Requires a portal configuration to be saved in the Stripe
 * dashboard (Settings > Billing > Customer portal) for the key's mode.
 */
export async function createStripeBillingPortalSession(customerId, returnUrl) {
  const apiKey = process.env.STRIPE_SECRET_KEY;
  if (!apiKey) throw new Error("STRIPE_SECRET_KEY is not configured");

  const body = new URLSearchParams();
  body.append("customer", customerId);
  body.append("return_url", returnUrl);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STRIPE_FETCH_TIMEOUT_MS);
  let response;
  try {
    response = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Stripe billing portal error ${response.status}: ${text}`);
  }

  return response.json();
}

export async function updateSubscriptionPeriod(stripeSubscriptionId, currentPeriodStart, currentPeriodEnd) {
  return query(
    `UPDATE webstoreSubscriptions
     SET currentPeriodStart = ?, currentPeriodEnd = ?, status = 'active', updatedAt = NOW()
     WHERE stripeSubscriptionId = ?`,
    [
      currentPeriodStart ? new Date(currentPeriodStart * 1000) : null,
      currentPeriodEnd ? new Date(currentPeriodEnd * 1000) : null,
      stripeSubscriptionId,
    ]
  );
}

// ---------------------------------------------------------------------------
// Webhook event idempotency
// ---------------------------------------------------------------------------

/**
 * A claim with no completedAt older than this is assumed to belong to a
 * process that died mid-event, and may be taken over by a Stripe retry.
 */
const WEBHOOK_CLAIM_STALE_MINUTES = 5;

/**
 * Claim a Stripe event for processing, atomically.
 *
 * hasWebhookEvent() followed by processing is check-then-act: Stripe retries
 * events, and a retry can arrive while the first delivery is still working.
 * Both deliveries would see "not processed" and both would credit the purchase.
 *
 * Inserting first makes the stripeEventId UNIQUE index the arbiter — exactly
 * one caller can win, and the loser is told to stand down before any money
 * moves. Handlers then fill in the detail via recordWebhookEvent(), which
 * upserts onto the claimed row, and completeWebhookEvent() marks it done.
 *
 * A claim that was never completed and has gone stale (the process died while
 * handling it) is taken over with a conditional UPDATE, so the event is not
 * lost for good.
 *
 * @returns {Promise<boolean>} true if this caller now owns the event
 */
export async function claimWebhookEvent(stripeEventId, eventType) {
  try {
    await query(
      `INSERT INTO webstoreWebhookEvents (stripeEventId, purchaseId, eventType, payload)
       VALUES (?, NULL, ?, NULL)`,
      [stripeEventId, eventType]
    );
    return true;
  } catch (error) {
    if (!(error?.code === "ER_DUP_ENTRY" || error?.errno === 1062)) throw error;
  }

  // Someone else claimed it. Take it over only if that claim is stale.
  const result = await query(
    `UPDATE webstoreWebhookEvents
        SET processedAt = NOW()
      WHERE stripeEventId = ?
        AND completedAt IS NULL
        AND processedAt < NOW() - INTERVAL ${WEBHOOK_CLAIM_STALE_MINUTES} MINUTE`,
    [stripeEventId]
  );
  return Number(result?.affectedRows || 0) === 1;
}

/** True once a claimed event has been fully processed. */
export async function isWebhookEventCompleted(stripeEventId) {
  const rows = await query(
    "SELECT completedAt FROM webstoreWebhookEvents WHERE stripeEventId = ? LIMIT 1",
    [stripeEventId]
  );
  return Boolean(rows[0]?.completedAt);
}

export async function completeWebhookEvent(stripeEventId) {
  return query(
    "UPDATE webstoreWebhookEvents SET completedAt = NOW() WHERE stripeEventId = ?",
    [stripeEventId]
  );
}

/**
 * Drop an unfinished claim after processing failed, so Stripe's retry (or a
 * manual resend from the dashboard) can run the event again.
 */
export async function releaseWebhookEvent(stripeEventId) {
  return query(
    "DELETE FROM webstoreWebhookEvents WHERE stripeEventId = ? AND completedAt IS NULL",
    [stripeEventId]
  );
}

export async function recordWebhookEvent({ stripeEventId, purchaseId, eventType, payload }) {
  // Upsert: the row usually already exists because claimWebhookEvent() created
  // it, so this fills in the purchase link and payload rather than colliding.
  return query(
    `INSERT INTO webstoreWebhookEvents (stripeEventId, purchaseId, eventType, payload)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       purchaseId = COALESCE(VALUES(purchaseId), purchaseId),
       eventType  = VALUES(eventType),
       payload    = COALESCE(VALUES(payload), payload)`,
    [stripeEventId, purchaseId || null, eventType, payload ? JSON.stringify(payload) : null]
  );
}

// ---------------------------------------------------------------------------
// Command execution via executorTasks
// ---------------------------------------------------------------------------

const PLAYER_UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * The recipient's UUID from their account, or null. A failed lookup never
 * blocks a paid grant: the command is then addressed by name as before.
 */
async function lookupPlayerUuid(username) {
  if (!username) return null;
  try {
    const rows = await query("SELECT uuid FROM users WHERE username = ? LIMIT 1", [username]);
    const uuid = rows?.[0]?.uuid;
    return typeof uuid === "string" && PLAYER_UUID.test(uuid) ? uuid : null;
  } catch (err) {
    console.error(`[webstore] could not look up the UUID for ${username}:`, err.message);
    return null;
  }
}

/**
 * Point a `lp user {{ username }} ...` command at the player's UUID.
 * LuckPerms refuses a Bedrock name (leading dot) on any server that does not
 * have allow-invalid-usernames on, and the task still reports "completed", so
 * a paid rank silently never arrives. It accepts a UUID everywhere.
 */
export function addressLuckPermsByUuid(template, uuid) {
  if (typeof template !== "string" || !uuid) return template;
  return template.replace(/^(\s*\/?(?:lp|luckperms|perm|perms|permission|permissions)\s+user\s+)\{\{\s*username\s*\}\}/i, "$1{{ uuid }}");
}

/**
 * Enqueue Minecraft console commands via executorTasks.
 * Each entry in `commands` is { commandTemplate, commandType } — only
 * entries with commandType === 'minecraft' are processed here.
 *
 * Returns an array of inserted commandRunIds.
 */
export async function enqueueCommands({
  purchaseId,
  stripeSubscriptionId = null,
  action,
  commands,
  metadata,
  priority = 5,
}) {
  if (!Array.isArray(commands) || !commands.length) return [];

  const minecraftCmds = commands.filter((c) => (c.commandType || "minecraft") === "minecraft");
  if (!minecraftCmds.length) return [];

  const uuid = metadata?.uuid || (await lookupPlayerUuid(metadata?.username));
  metadata = { ...metadata, uuid: uuid || "" };

  // All of a purchase's commands, and each task's run row, commit together.
  // The webhook treats "any grant run exists" as already fulfilled, so a
  // partial enqueue followed by a Stripe retry would either grant twice or
  // never deliver the remaining commands.
  return withPoolTransaction(async (query) => {
    const runIds = [];

    for (const cmd of minecraftCmds) {
      const resolvedCommand = resolveCommandTemplate(addressLuckPermsByUuid(cmd.commandTemplate, uuid), metadata);

      // Insert executor task — picked up by zander-addon and run as a console command.
      // Use the command's configured serverSlug so the right server claims the task.
      const taskSlug = cmd.serverSlug || "any";
      const taskResult = await query(
        `INSERT INTO executorTasks (slug, command, status, priority, metadata, createdAt, updatedAt)
         VALUES (?, ?, 'pending', ?, ?, NOW(), NOW())`,
        [
          taskSlug,
          resolvedCommand,
          priority,
          JSON.stringify({ source: "webstore", purchaseId, action, ...metadata }),
        ]
      );

      const executorTaskId = taskResult.insertId;

      const runResult = await query(
        `INSERT INTO webstoreCommandRuns
           (purchaseId, stripeSubscriptionId, action, commandTemplate,
            resolvedCommand, executorTaskId, status, attempts)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', 0)`,
        [
          purchaseId,
          stripeSubscriptionId || null,
          action,
          cmd.commandTemplate,
          resolvedCommand,
          executorTaskId,
        ]
      );

      runIds.push(runResult.insertId);
    }

    return runIds;
  });
}

/**
 * Execute Discord role commands immediately (no queue needed — Discord API is fast).
 * Each entry in `commands` with commandType === 'discord_role' causes a role
 * add (grant) or remove (revoke) on the recipient's linked Discord account.
 *
 * @param {object} opts
 * @param {number}   opts.purchaseId
 * @param {string|null} opts.stripeSubscriptionId
 * @param {'grant'|'revoke'} opts.action
 * @param {Array<{commandTemplate:string, commandType:string}>} opts.commands
 * @param {string}   opts.recipientMinecraftUsername
 * @param {object}   opts.discordClient  - Discord.js client
 * @param {string}   opts.guildId        - Discord guild ID from config
 */
export async function executeDiscordRoleCommands({
  purchaseId,
  stripeSubscriptionId = null,
  action,
  commands,
  recipientMinecraftUsername,
  discordClient,
  guildId,
}) {
  const roleCmds = (commands || []).filter((c) => c.commandType === "discord_role");
  if (!roleCmds.length) return;

  // Look up the recipient's Discord ID via their Minecraft username
  const userRows = await query(
    "SELECT discordId FROM users WHERE username = ? LIMIT 1",
    [recipientMinecraftUsername]
  );
  const discordId = userRows?.[0]?.discordId;

  if (!discordId) {
    console.warn(
      `[webstore] discord_role ${action}: no Discord account linked for "${recipientMinecraftUsername}" — deferring role commands until they link`
    );
    // 'deferred', not 'failed': the rest of the purchase still delivered, and
    // retryDeferredDiscordRoles() re-drives these when the recipient links their
    // Discord account.
    for (const cmd of roleCmds) {
      await query(
        `INSERT INTO webstoreCommandRuns
           (purchaseId, stripeSubscriptionId, action, commandTemplate,
            resolvedCommand, executorTaskId, status, attempts, lastError)
         VALUES (?, ?, ?, ?, ?, NULL, 'deferred', 0, ?)`,
        [
          purchaseId,
          stripeSubscriptionId || null,
          action,
          cmd.commandTemplate,
          `discord_role:${action}:${cmd.commandTemplate.trim()}`,
          `Recipient "${recipientMinecraftUsername}" has no linked Discord account — deferred until they link`,
        ]
      );
    }
    return;
  }

  let member = null;
  try {
    const guild = discordClient?.guilds?.cache?.get(guildId);
    member = guild ? await guild.members.fetch(discordId).catch(() => null) : null;
  } catch {
    member = null;
  }

  for (const cmd of roleCmds) {
    const roleId = cmd.commandTemplate.trim();
    let status = "completed";
    let lastError = null;

    try {
      if (!member) throw new Error(`Guild member not found for Discord ID ${discordId}`);
      if (action === "grant") {
        await member.roles.add(roleId);
      } else {
        await member.roles.remove(roleId);
      }
    } catch (err) {
      status = "failed";
      lastError = err.message;
      console.error(
        `[webstore] discord_role ${action} role ${roleId} for ${recipientMinecraftUsername}:`,
        err.message
      );
    }

    await query(
      `INSERT INTO webstoreCommandRuns
         (purchaseId, stripeSubscriptionId, action, commandTemplate,
          resolvedCommand, executorTaskId, status, attempts, lastError)
       VALUES (?, ?, ?, ?, ?, NULL, ?, 1, ?)`,
      [
        purchaseId,
        stripeSubscriptionId || null,
        action,
        cmd.commandTemplate,
        `discord_role:${action}:${roleId}`,
        status,
        lastError,
      ]
    );
  }
}

/**
 * Re-drive `discord_role` command runs that were left `deferred` because the
 * recipient had no linked Discord account at purchase time. Call this after a
 * user links their Discord account.
 *
 * @param {object} opts
 * @param {number} opts.userId       the Zander user who just linked Discord
 * @param {object} opts.discordClient Discord.js / Sapphire client
 * @param {string} opts.guildId       Discord guild ID (config.discord.guildId)
 * @returns {Promise<{processed:number, completed:number, failed:number}>}
 */
export async function retryDeferredDiscordRoles({ userId, discordClient, guildId }) {
  const result = { processed: 0, completed: 0, failed: 0 };
  if (!userId || !discordClient || !guildId) return result;

  const userRows = await query(
    "SELECT userId, username, discordId FROM users WHERE userId = ? LIMIT 1",
    [userId]
  );
  const user = userRows?.[0];
  if (!user?.discordId || !user?.username) return result;

  // Deferred discord_role runs for purchases whose *recipient* is this user.
  // Ordered, and with the purchase/subscription state, so a grant that was
  // later revoked (or whose subscription has ended) is not re-applied.
  const runs = await query(
    `SELECT cr.commandRunId, cr.purchaseId, cr.action, cr.commandTemplate,
            p.status AS purchaseStatus, p.purchaseType,
            (SELECT s.status FROM webstoreSubscriptions s
              WHERE s.purchaseId = cr.purchaseId
              ORDER BY s.subscriptionId DESC LIMIT 1) AS subscriptionStatus
       FROM webstoreCommandRuns cr
       JOIN webstorePurchases p ON p.purchaseId = cr.purchaseId
      WHERE cr.status = 'deferred'
        AND cr.resolvedCommand LIKE 'discord_role:%'
        AND LOWER(p.recipientMinecraftUsername) = LOWER(?)
      ORDER BY cr.commandRunId ASC`,
    [user.username]
  );
  if (!runs.length) return result;

  const plan = planDeferredRoleRuns(runs);
  const toApply = [];
  for (const { run, decision } of plan) {
    if (decision === "superseded" || decision === "inactive") {
      await updateCommandRunStatus(
        run.commandRunId,
        "completed",
        decision === "superseded"
          ? "Skipped: superseded by a later deferred run for the same role"
          : "Skipped: purchase no longer entitles the recipient to this role"
      );
      continue;
    }
    toApply.push(run);
  }
  if (!toApply.length) return result;

  let member = null;
  try {
    const guild = discordClient?.guilds?.cache?.get(guildId) || (await discordClient.guilds.fetch(guildId));
    member = guild ? await guild.members.fetch(user.discordId).catch(() => null) : null;
  } catch {
    member = null;
  }

  for (const run of toApply) {
    result.processed++;
    const roleId = String(run.commandTemplate || "").trim();
    let status = "completed";
    let lastError = null;
    try {
      if (!member) throw new Error(`Guild member not found for Discord ID ${user.discordId}`);
      if (run.action === "revoke") await member.roles.remove(roleId);
      else await member.roles.add(roleId);
    } catch (err) {
      status = "failed";
      lastError = err.message;
      console.error(
        `[webstore] retryDeferredDiscordRoles: ${run.action} role ${roleId} for ${user.username}:`,
        err.message
      );
    }
    await updateCommandRunStatus(run.commandRunId, status, lastError);
    if (status === "completed") result.completed++;
    else result.failed++;
  }

  console.info(
    `[webstore] retryDeferredDiscordRoles for ${user.username}: ` +
      `${result.completed} granted, ${result.failed} failed of ${result.processed}`
  );
  return result;
}

// ---------------------------------------------------------------------------
// Physical (Printify) fulfilment
// ---------------------------------------------------------------------------

/** True when an item resolved from the storefront is a physical Printify item. */
export function isPhysicalItem(item) {
  return Boolean(item && item.fulfillmentType === "printify" && item.printify?.productId && item.printify?.variantId);
}

/** Printify line_items array for an item (quantity from its metadata). */
export function printifyLineItemsFor(item, quantity = null) {
  return [
    {
      product_id: item.printify.productId,
      variant_id: item.printify.variantId,
      quantity: Number.isInteger(quantity) && quantity > 0 ? quantity : item.printify.quantity || 1,
    },
  ];
}

/**
 * Live shipping quote for a physical item to a destination address.
 * Returns the STANDARD cost in cents, or null when the destination has no
 * standard rate (not shippable) — the caller then refuses checkout.
 *
 * @throws PrintifyError on transport/API failure (caller treats as "try again")
 */
export async function quotePhysicalShipping(item, address) {
  const costs = await printifyCalculateShipping(printifyLineItemsFor(item), address);
  const standard = costs?.standard;
  return Number.isInteger(standard) ? standard : null;
}

/**
 * Persist the Printify order reference and status on a purchase, and optionally
 * transition its status (e.g. to "fulfilled").
 */
export async function updatePurchasePrintify({ purchaseId, printifyOrderId, printifyStatus, status = null }) {
  return query(
    `UPDATE webstorePurchases
       SET printifyOrderId = COALESCE(?, printifyOrderId),
           printifyStatus  = COALESCE(?, printifyStatus),
           status          = COALESCE(?, status),
           updatedAt       = NOW()
     WHERE purchaseId = ?`,
    [printifyOrderId || null, printifyStatus || null, status || null, purchaseId]
  );
}

/**
 * Fulfil a paid physical purchase by creating the Printify order from the
 * address snapshot captured at checkout and (optionally) sending it to
 * production.
 *
 * Idempotency: external_id is "zander-<purchaseId>". If the purchase already
 * has a printifyOrderId this is a no-op; if Printify returns a 409 conflict on
 * the external_id (a prior attempt created it) we treat that as success. Any
 * other failure throws so the webhook leaves the purchase in "paid" for a
 * retry rather than marking it fulfilled.
 *
 * @param {object} purchase a paid webstorePurchases row (with ship* columns)
 * @param {object} item     the resolved storefront item (carries printify ids)
 */
export async function fulfillPhysicalPurchase(purchase, item, { autoSendToProduction = true } = {}) {
  if (purchase.printifyOrderId) {
    console.log(`[webstore] purchase ${purchase.purchaseId} already has Printify order ${purchase.printifyOrderId} — skipping`);
    return { orderId: purchase.printifyOrderId, skipped: true };
  }
  if (!isPrintifyConfigured()) {
    throw new Error("Printify is not configured (PRINTIFY_API_TOKEN missing) — cannot fulfil physical order");
  }
  if (!isPhysicalItem(item)) {
    throw new Error(`Purchase ${purchase.purchaseId} is physical but item ${purchase.itemSlug} has no Printify mapping`);
  }

  const address = {
    firstName: (purchase.shipName || "").split(" ")[0] || purchase.shipName || "",
    lastName: (purchase.shipName || "").split(" ").slice(1).join(" ") || "",
    email: purchase.shipEmail || "",
    phone: purchase.shipPhone || "",
    country: purchase.shipCountry || "",
    region: purchase.shipRegion || "",
    address1: purchase.shipAddress1 || "",
    address2: purchase.shipAddress2 || "",
    city: purchase.shipCity || "",
    zip: purchase.shipZip || "",
  };

  const externalId = `zander-${purchase.purchaseId}`;
  let order;
  try {
    order = await printifyCreateOrder({
      externalId,
      label: `CFC Webstore #${purchase.purchaseId}`,
      lineItems: printifyLineItemsFor(item),
      address,
      shippingMethod: SHIPPING_METHOD.STANDARD,
      sendShippingNotification: true,
    });
  } catch (err) {
    if (err instanceof PrintifyError && err.status === 409) {
      // Already created on a prior attempt; the conflict body does not carry
      // the order id, so leave fulfilment to the next webhook/replay which
      // will find printifyOrderId once a successful create records it. Record
      // what we know and treat as handled.
      console.warn(`[webstore] Printify 409 conflict for ${externalId} — order already exists`);
      await updatePurchasePrintify({ purchaseId: purchase.purchaseId, printifyStatus: "duplicate" });
      return { orderId: null, conflict: true };
    }
    throw err;
  }

  const orderId = order?.id ? String(order.id) : null;
  await updatePurchasePrintify({ purchaseId: purchase.purchaseId, printifyOrderId: orderId, printifyStatus: "created" });

  // Auto send to production unless staff have switched it to hold-for-review.
  const autoSend = autoSendToProduction !== false;
  if (orderId && autoSend) {
    try {
      await printifySendToProduction(orderId);
      await updatePurchasePrintify({ purchaseId: purchase.purchaseId, printifyStatus: "in_production", status: "fulfilled" });
    } catch (err) {
      // The order exists and is charged-on-submit; production submission failed
      // but the order is safe in Printify. Leave the purchase "paid" so it is
      // flagged for a manual send, and surface the error.
      console.error(`[webstore] Printify send_to_production failed for order ${orderId}:`, err.message);
      await updatePurchasePrintify({ purchaseId: purchase.purchaseId, printifyStatus: "on_hold_send_failed" });
      throw err;
    }
  } else if (orderId) {
    // Held for manual review by configuration.
    await updatePurchasePrintify({ purchaseId: purchase.purchaseId, printifyStatus: "on_hold", status: "fulfilled" });
  }

  console.log(`[webstore] Printify order ${orderId} created for purchase ${purchase.purchaseId} (autoSend=${autoSend})`);
  return { orderId, autoSend };
}

// ---------------------------------------------------------------------------
// High-level fulfillment helpers
// ---------------------------------------------------------------------------

/**
 * Run all grant commands for a completed purchase.
 * Minecraft commands are queued via executorTasks; Discord role commands run immediately.
 * Marks the purchase fulfilled if there are no commands at all.
 *
 * @param {object} purchase
 * @param {object} item
 * @param {{ discordClient, guildId }} [discord]
 */
export async function fulfillPurchase(purchase, item, discord = {}) {
  if (!item) {
    // The customer has paid but the Stripe price/product can no longer be
    // resolved (deactivated between checkout and webhook, say). Marking this
    // "fulfilled" would hide a paid-for order that granted nothing.
    console.error(`[webstore] purchase ${purchase.purchaseId} paid but its item could not be resolved; marking failed`);
    await updatePurchaseStatus(purchase.purchaseId, "failed");
    return;
  }
  if (!Array.isArray(item.grantCommands) || !item.grantCommands.length) {
    await updatePurchaseStatus(purchase.purchaseId, "fulfilled");
    return;
  }

  const metadata = buildCommandMetadata(purchase);
  await enqueueCommands({
    purchaseId: purchase.purchaseId,
    stripeSubscriptionId: purchase.stripeSubscriptionId || null,
    action: "grant",
    commands: item.grantCommands,
    metadata,
  });
  if (discord.discordClient) {
    await executeDiscordRoleCommands({
      purchaseId: purchase.purchaseId,
      stripeSubscriptionId: purchase.stripeSubscriptionId || null,
      action: "grant",
      commands: item.grantCommands,
      recipientMinecraftUsername: purchase.recipientMinecraftUsername,
      discordClient: discord.discordClient,
      guildId: discord.guildId,
    });
  }
}

/** Whether a renewal invoice's grant commands are already in the queue. */
async function renewalCommandsQueued(stripeSubscriptionId, invoiceId) {
  // The invoice id is a Stripe id (letters, digits, underscore), stored as-is
  // in the task's JSON metadata by enqueueCommands.
  const needle = `"invoiceId":${JSON.stringify(String(invoiceId))}`;
  const rows = await query(
    `SELECT COUNT(*) AS total
       FROM webstoreCommandRuns cr
       JOIN executorTasks t ON t.executorTaskId = cr.executorTaskId
      WHERE cr.stripeSubscriptionId = ? AND cr.action = 'grant'
        AND INSTR(t.metadata, ?) > 0`,
    [stripeSubscriptionId, needle]
  );
  return Number(rows[0]?.total || 0) > 0;
}

/**
 * Run grant commands for a subscription renewal period.
 *
 * @param {object} subscription
 * @param {Array<{commandTemplate,commandType}>} grantCommands
 * @param {{ discordClient, guildId }} [discord]
 */
export async function fulfillSubscriptionRenewal(subscription, grantCommands, discord = {}, { invoiceId = null } = {}) {
  if (!grantCommands.length) return;

  // A retried webhook must not queue the same invoice's commands again: for a
  // "give a key" command that is a second key. Discord roles below are safe to
  // repeat, and a retry may be the only chance to finish them.
  const alreadyQueued = invoiceId
    ? await renewalCommandsQueued(subscription.stripeSubscriptionId, invoiceId)
    : false;

  const metadata = {
    username: subscription.recipientMinecraftUsername,
    purchaserUsername: publicGifterName(subscription),
    purchaserUsernameReal: subscription.purchaserMinecraftUsername,
    purchaseId: subscription.purchaseId,
    itemSlug: subscription.stripePriceId,
    purchaseType: "subscription",
    isGift:
      subscription.recipientMinecraftUsername !== subscription.purchaserMinecraftUsername
        ? "true"
        : "false",
    ...(invoiceId ? { invoiceId: String(invoiceId) } : {}),
  };

  if (!alreadyQueued) {
    await enqueueCommands({
      purchaseId: subscription.purchaseId,
      stripeSubscriptionId: subscription.stripeSubscriptionId,
      action: "grant",
      commands: grantCommands,
      metadata,
    });
  }
  if (discord.discordClient) {
    await executeDiscordRoleCommands({
      purchaseId: subscription.purchaseId,
      stripeSubscriptionId: subscription.stripeSubscriptionId,
      action: "grant",
      commands: grantCommands,
      recipientMinecraftUsername: subscription.recipientMinecraftUsername,
      discordClient: discord.discordClient,
      guildId: discord.guildId,
    });
  }
}

/** One revoke command as it would run for a player, for comparing two of them. */
function revokeCommandKey(cmd, recipient) {
  const type = cmd.commandType || "minecraft";
  const command = resolveCommandTemplate(cmd.commandTemplate, { username: recipient })
    .trim()
    .replace(/^\//, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
  return `${type}|${command}`;
}

/**
 * Leave out the revoke commands that would take away something the player
 * still holds through another purchase: an active or past_due subscription, or
 * a one-time purchase that was paid for and not refunded. Without this, a
 * monthly rank ending also stripped the same rank bought permanently.
 *
 * A command is kept back when another live entitlement of the same recipient
 * has the same revoke command (same type, same command once the player's name
 * is filled in, and the same server unless either runs on any server).
 *
 * @param {object} opts
 * @param {string} opts.recipient                        Minecraft username
 * @param {Array<{commandTemplate,commandType,serverSlug}>} opts.revokeCommands
 * @param {string|null} [opts.exceptStripeSubscriptionId]  the subscription that is ending
 * @param {number|null} [opts.exceptPurchaseId]            the purchase being reversed
 * @returns {Promise<Array>} the commands that should still run
 */
export async function dropRevokesStillEntitled({
  recipient,
  revokeCommands,
  exceptStripeSubscriptionId = null,
  exceptPurchaseId = null,
}) {
  if (!Array.isArray(revokeCommands) || !revokeCommands.length || !recipient) return revokeCommands || [];

  const held = await query(
    `SELECT stripePriceId AS priceId
       FROM webstoreSubscriptions
      WHERE recipientMinecraftUsername = ?
        AND status IN ('active', 'past_due')
        AND stripeSubscriptionId <> ?
     UNION
     SELECT itemSlug AS priceId
       FROM webstorePurchases
      WHERE recipientMinecraftUsername = ?
        AND purchaseType = 'one_time'
        AND status IN ('paid', 'fulfilled')
        AND purchaseId <> ?`,
    [recipient, exceptStripeSubscriptionId || "", recipient, Number(exceptPurchaseId) || 0]
  );
  const priceIds = [...new Set(held.map((row) => row.priceId).filter(Boolean))];
  if (!priceIds.length) return revokeCommands;

  const stillHeld = await query(
    `SELECT commandTemplate, commandType, serverSlug
       FROM webstoreStripeCommands
      WHERE action = 'revoke' AND stripePriceId IN (${priceIds.map(() => "?").join(",")})`,
    priceIds
  );
  if (!stillHeld.length) return revokeCommands;

  const sameServer = (a, b) => {
    const left = a.serverSlug || "any";
    const right = b.serverSlug || "any";
    return left === "any" || right === "any" || left === right;
  };
  return revokeCommands.filter((cmd) => {
    const key = revokeCommandKey(cmd, recipient);
    const keep = !stillHeld.some((other) => revokeCommandKey(other, recipient) === key && sameServer(cmd, other));
    if (!keep) {
      console.log(`[webstore] revoke skipped for ${recipient}, still held through another purchase: ${cmd.commandTemplate}`);
    }
    return keep;
  });
}

/**
 * Run revoke commands when a subscription is cancelled or expires.
 *
 * @param {object} subscription
 * @param {Array<{commandTemplate,commandType}>} revokeCommands
 * @param {{ discordClient, guildId }} [discord]
 */
export async function revokeSubscription(subscription, revokeCommands, discord = {}) {
  revokeCommands = await dropRevokesStillEntitled({
    recipient: subscription.recipientMinecraftUsername,
    revokeCommands,
    exceptStripeSubscriptionId: subscription.stripeSubscriptionId,
  });
  if (!revokeCommands.length) return;

  const metadata = {
    username: subscription.recipientMinecraftUsername,
    purchaserUsername: publicGifterName(subscription),
    purchaserUsernameReal: subscription.purchaserMinecraftUsername,
    purchaseId: subscription.purchaseId,
    itemSlug: subscription.stripePriceId,
    purchaseType: "subscription",
    isGift:
      subscription.recipientMinecraftUsername !== subscription.purchaserMinecraftUsername
        ? "true"
        : "false",
  };

  await enqueueCommands({
    purchaseId: subscription.purchaseId,
    stripeSubscriptionId: subscription.stripeSubscriptionId,
    action: "revoke",
    commands: revokeCommands,
    metadata,
  });
  if (discord.discordClient) {
    await executeDiscordRoleCommands({
      purchaseId: subscription.purchaseId,
      stripeSubscriptionId: subscription.stripeSubscriptionId,
      action: "revoke",
      commands: revokeCommands,
      recipientMinecraftUsername: subscription.recipientMinecraftUsername,
      discordClient: discord.discordClient,
      guildId: discord.guildId,
    });
  }
}

/**
 * Run revoke commands for a one-time purchase that was refunded or lost to a
 * chargeback.
 *
 * @param {object} purchase
 * @param {Array<{commandTemplate,commandType}>} revokeCommands
 * @param {{ discordClient, guildId }} [discord]
 */
export async function revokePurchase(purchase, revokeCommands, discord = {}) {
  revokeCommands = await dropRevokesStillEntitled({
    recipient: purchase.recipientMinecraftUsername,
    revokeCommands,
    exceptPurchaseId: purchase.purchaseId,
  });
  if (!revokeCommands.length) return;

  const metadata = buildCommandMetadata(purchase);
  await enqueueCommands({
    purchaseId: purchase.purchaseId,
    stripeSubscriptionId: purchase.stripeSubscriptionId || null,
    action: "revoke",
    commands: revokeCommands,
    metadata,
  });
  if (discord.discordClient) {
    await executeDiscordRoleCommands({
      purchaseId: purchase.purchaseId,
      stripeSubscriptionId: purchase.stripeSubscriptionId || null,
      action: "revoke",
      commands: revokeCommands,
      recipientMinecraftUsername: purchase.recipientMinecraftUsername,
      discordClient: discord.discordClient,
      guildId: discord.guildId,
    });
  }
}

function buildCommandMetadata(purchase) {
  return {
    username: purchase.recipientMinecraftUsername,
    purchaserUsername: publicGifterName(purchase),
    purchaserUsernameReal: purchase.purchaserMinecraftUsername,
    purchaseId: purchase.purchaseId,
    itemSlug: purchase.itemSlug,
    purchaseType: purchase.purchaseType,
    isGift: purchase.isGift === 1 || purchase.isGift === true ? "true" : "false",
  };
}

// ---------------------------------------------------------------------------
// Transaction audit ledger
// ---------------------------------------------------------------------------

/**
 * Insert one webstoreTransactions row. A row with a stripeRef is written at
 * most once (UNIQUE index), so a retried webhook cannot record a payment twice.
 */
function insertWebstoreTransaction({ purchaseId, userId, direction, counterparty, amountCents, currency, stripeRef }) {
  return query(
    `INSERT INTO webstoreTransactions
       (purchaseId, userId, direction, counterpartyMinecraftUsername, amountCents, currency, stripeRef)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE transactionId = transactionId`,
    [purchaseId, userId, direction, counterparty, amountCents, currency, stripeRef || null]
  );
}

/**
 * Record an outgoing transaction for the purchaser, plus an incoming
 * transaction for the recipient if they have a registered account (gift case).
 * `stripeRef` identifies the payment (e.g. "checkout:cs_...", "invoice:in_...").
 */
export async function createTransactionsForPurchase({
  purchaseId,
  payerUserId,
  payerMinecraftUsername,
  recipientMinecraftUsername,
  amountCents,
  currency,
  stripeRef = null,
}) {
  // Outgoing for the payer
  await insertWebstoreTransaction({
    purchaseId,
    userId: payerUserId,
    direction: "outgoing",
    counterparty: recipientMinecraftUsername,
    amountCents,
    currency,
    stripeRef,
  });

  // Incoming for the recipient — only if it's a gift to a registered user
  if (payerMinecraftUsername !== recipientMinecraftUsername) {
    const rows = await query(
      "SELECT userId FROM users WHERE username = ? LIMIT 1",
      [recipientMinecraftUsername]
    );
    const recipientUserId = rows?.[0]?.userId;
    if (recipientUserId) {
      await insertWebstoreTransaction({
        purchaseId,
        userId: recipientUserId,
        direction: "incoming",
        counterparty: payerMinecraftUsername,
        amountCents,
        currency,
        stripeRef: stripeRef ? `${stripeRef}:incoming` : null,
      });
    }
  }
}

/**
 * Record money given back for a purchase (refund or lost dispute) against the
 * payer. Revenue totals subtract these rows.
 */
export async function createRefundTransaction({ purchase, amountCents, currency, stripeRef }) {
  return insertWebstoreTransaction({
    purchaseId: purchase.purchaseId,
    userId: purchase.userId,
    direction: "refund",
    counterparty: purchase.recipientMinecraftUsername,
    amountCents,
    currency,
    stripeRef,
  });
}

/** Total already recorded as refunded for one Stripe charge (refund:<chargeId>:... rows). */
export async function getRecordedRefundCentsForCharge(chargeId) {
  const rows = await query(
    `SELECT COALESCE(SUM(amountCents), 0) AS total
       FROM webstoreTransactions
      WHERE direction = 'refund' AND stripeRef LIKE ?`,
    [`refund:${String(chargeId).replace(/[%_\\]/g, "\\$&")}:%`]
  );
  return Number(rows[0]?.total || 0);
}

// ---------------------------------------------------------------------------
// Revenue totals (Finance Centre support figure, dashboard revenue card)
// ---------------------------------------------------------------------------

/**
 * Money taken through the webstore, net of refunds, per currency. Built from
 * webstoreTransactions (one 'outgoing' row per payment: first purchase and
 * every renewal), so subscription renewals count and currencies never mix.
 * Both bounds are optional; endDate is exclusive.
 *
 * @returns {Promise<Array<{currency: string, totalCents: number}>>}
 */
export async function getWebstoreRevenueByCurrency(startDate = null, endDate = null) {
  const where = ["direction IN ('outgoing', 'refund')"];
  const params = [];
  if (startDate) { where.push("createdAt >= ?"); params.push(startDate); }
  if (endDate) { where.push("createdAt < ?"); params.push(endDate); }
  const rows = await query(
    `SELECT UPPER(currency) AS currency,
            COALESCE(SUM(CASE WHEN direction = 'refund' THEN -amountCents ELSE amountCents END), 0) AS totalCents
       FROM webstoreTransactions
      WHERE ${where.join(" AND ")}
      GROUP BY UPPER(currency)
      ORDER BY totalCents DESC`,
    params
  );
  return rows.map((r) => ({ currency: r.currency, totalCents: Number(r.totalCents || 0) }));
}

// ---------------------------------------------------------------------------
// Command sync helpers (used by webstoreCommandSyncCron)
// ---------------------------------------------------------------------------

/**
 * Return command runs that are still queued or processing, joined with their
 * executor task status so the cron can update them accordingly.
 */
export async function getCommandRunsNeedingSync(limit = 100) {
  return query(
    `SELECT cr.commandRunId, cr.purchaseId, cr.executorTaskId, cr.status,
            cr.attempts, et.status AS taskStatus, et.result AS taskResult
     FROM webstoreCommandRuns cr
     JOIN executorTasks et ON cr.executorTaskId = et.executorTaskId
     WHERE cr.status IN ('queued', 'processing')
       -- Only rows the cron will act on: a run still waiting on a pending task
       -- (e.g. its server is offline) is never touched, so including it would let
       -- 100+ such rows hold the head of the list and starve everything else.
       AND (et.status IN ('completed', 'failed')
            OR (et.status = 'processing' AND cr.status <> 'processing'))
     ORDER BY cr.updatedAt ASC
     LIMIT ?`,
    [limit]
  );
}

export async function updateCommandRunStatus(commandRunId, status, lastError = null) {
  return query(
    `UPDATE webstoreCommandRuns
     SET status = ?, lastError = ?, updatedAt = NOW()
     WHERE commandRunId = ?`,
    [status, lastError, commandRunId]
  );
}

export async function incrementCommandRunAttempts(commandRunId, lastError = null) {
  return query(
    `UPDATE webstoreCommandRuns
     SET attempts = attempts + 1, lastError = ?, updatedAt = NOW()
     WHERE commandRunId = ?`,
    [lastError, commandRunId]
  );
}

/** Reset an executor task to pending so it is retried by zander-addon. */
export async function resetExecutorTask(executorTaskId) {
  return query(
    `UPDATE executorTasks
     SET status = 'pending', executedBy = NULL, result = NULL,
         processedAt = NULL, updatedAt = NOW()
     WHERE executorTaskId = ?`,
    [executorTaskId]
  );
}

/**
 * Return paid purchases that have at least one command run, so the cron can
 * mark them fulfilled or failed once every command has finished.
 */
export async function getPaidPurchasesWithCommandRuns() {
  // Chosen by the purchase's own status, not by its runs' statuses. Picking
  // only purchases with a run still waiting missed every purchase whose
  // commands had all finished, so those showed "Processing" for good.
  return query(
    `SELECT DISTINCT cr.purchaseId
     FROM webstoreCommandRuns cr
     JOIN webstorePurchases p ON p.purchaseId = cr.purchaseId
     WHERE p.status = 'paid'`,
    []
  );
}

export async function getAllPurchases(limit = 20, offset = 0) {
  return query(
    `SELECT purchaseId, userId, itemName, purchaseType,
            purchaserMinecraftUsername, recipientMinecraftUsername,
            amountCents, currency, isGift, isAnonymous, status, createdAt
     FROM webstorePurchases
     ORDER BY createdAt DESC
     LIMIT ? OFFSET ?`,
    [limit, offset]
  );
}

export async function getAllPurchasesCount() {
  const rows = await query("SELECT COUNT(*) AS total FROM webstorePurchases");
  return Number(rows[0]?.total || 0);
}

export async function getActiveSubscriptionsCount() {
  const rows = await query(
    "SELECT COUNT(*) AS total FROM webstoreSubscriptions WHERE status = 'active'"
  );
  return Number(rows[0]?.total || 0);
}

export async function getAllCommands() {
  return query(
    `SELECT commandId, stripePriceId, action, commandType, commandTemplate, serverSlug, sortOrder, createdAt
     FROM webstoreStripeCommands
     ORDER BY stripePriceId ASC, action ASC, sortOrder ASC`
  );
}

// ---------------------------------------------------------------------------
// Webstore command CRUD
// ---------------------------------------------------------------------------

export async function getCommandById(commandId) {
  const rows = await query(
    `SELECT commandId, stripePriceId, action, commandType, commandTemplate, serverSlug, sortOrder, createdAt
     FROM webstoreStripeCommands
     WHERE commandId = ?
     LIMIT 1`,
    [commandId]
  );
  return rows[0] || null;
}

export async function createCommand({ stripePriceId, action, commandType, commandTemplate, serverSlug, sortOrder }) {
  const result = await query(
    `INSERT INTO webstoreStripeCommands
       (stripePriceId, action, commandType, commandTemplate, serverSlug, sortOrder)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      stripePriceId,
      action,
      commandType || "minecraft",
      commandTemplate,
      serverSlug || null,
      parseInt(sortOrder, 10) || 0,
    ]
  );
  return result.insertId;
}

export async function updateCommand(commandId, { action, commandType, commandTemplate, serverSlug, sortOrder }) {
  return query(
    `UPDATE webstoreStripeCommands
     SET action = ?, commandType = ?, commandTemplate = ?, serverSlug = ?, sortOrder = ?
     WHERE commandId = ?`,
    [
      action,
      commandType || "minecraft",
      commandTemplate,
      serverSlug || null,
      parseInt(sortOrder, 10) || 0,
      commandId,
    ]
  );
}

/**
 * Copy a price's commands and storefront settings onto a replacement price
 * (a price change makes a new Stripe price; see lib/webstore/stripeAdmin.mjs).
 * The old price keeps its own rows, so purchases already on it still fulfil.
 */
export async function copyPriceConfiguration(fromPriceId, toPriceId) {
  return withPoolTransaction(async (q) => {
    const commands = await q(
      `INSERT INTO webstoreStripeCommands (stripePriceId, action, commandType, commandTemplate, serverSlug, sortOrder)
       SELECT ?, action, commandType, commandTemplate, serverSlug, sortOrder
         FROM webstoreStripeCommands WHERE stripePriceId = ?`,
      [toPriceId, fromPriceId]
    );
    await q(
      `INSERT INTO webstoreItemSettings (stripePriceId, categoryId, categoryManual, visible, sortOrder, availableFrom, availableUntil)
       SELECT ?, categoryId, categoryManual, visible, sortOrder, availableFrom, availableUntil
         FROM webstoreItemSettings WHERE stripePriceId = ?`,
      [toPriceId, fromPriceId]
    );
    // Without these the new price could be bought by any rank.
    await q(
      `INSERT INTO webstoreItemRankAccess (stripePriceId, rankSlug)
       SELECT ?, rankSlug FROM webstoreItemRankAccess WHERE stripePriceId = ?`,
      [toPriceId, fromPriceId]
    );
    // Point what refers to the product at the new price: rank catalogue
    // entries (/ranks) and scheduled show/hide steps.
    const catalogue = await q(
      `SELECT id, stripePriceIds FROM rankCatalog WHERE JSON_CONTAINS(stripePriceIds, JSON_QUOTE(?))`,
      [fromPriceId]
    );
    for (const row of catalogue) {
      const ids = typeof row.stripePriceIds === "string" ? JSON.parse(row.stripePriceIds) : row.stripePriceIds || [];
      const next = [...new Set(ids.map((id) => (id === fromPriceId ? toPriceId : id)))];
      await q(`UPDATE rankCatalog SET stripePriceIds = ? WHERE id = ?`, [JSON.stringify(next), row.id]);
    }
    const jobs = await q(
      `UPDATE scheduled_job_actions
          SET payload = JSON_SET(payload, '$.stripePriceId', ?)
        WHERE actionType = 'webstore_visibility'
          AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.stripePriceId')) = ?`,
      [toPriceId, fromPriceId]
    );
    return {
      commandsCopied: commands?.affectedRows || 0,
      rankCatalogEntries: catalogue.length,
      scheduledSteps: jobs?.affectedRows || 0,
    };
  });
}

export async function deleteCommand(commandId) {
  return query(
    "DELETE FROM webstoreStripeCommands WHERE commandId = ?",
    [commandId]
  );
}
