/**
 * lib/webstore/stripeAdmin.mjs
 *
 * Writes to the Stripe catalogue for the MCP webstore tools: create a product,
 * edit its name, description, image and metadata, and change its price.
 *
 * Stripe prices cannot be edited, so a price change makes a new price on the
 * same product, copies the old price's grant/revoke commands and storefront
 * settings onto it (they are keyed by price id), makes it the product's default
 * and archives the old one. The old price's commands stay, so a checkout or
 * subscription already on the old price still fulfils.
 *
 * Uses the global fetch and takes the DB step as a callback, so it is
 * unit-testable without Stripe or a database.
 */

const STRIPE_TIMEOUT_MS = 15_000;

/** Encode a nested object the way Stripe's API wants it (a[b][c]=v). */
export function encodeForm(params, prefix = "", out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (Array.isArray(value)) {
      value.forEach((v, i) => {
        if (v !== null && typeof v === "object") encodeForm(v, `${name}[${i}]`, out);
        else out.append(`${name}[${i}]`, String(v));
      });
    } else if (value !== null && typeof value === "object") {
      encodeForm(value, name, out);
    } else {
      // Stripe clears a field when it is sent as an empty string.
      out.append(name, value === null ? "" : String(value));
    }
  }
  return out;
}

export async function stripeRequest(method, path, params = null) {
  const apiKey = process.env.STRIPE_SECRET_KEY;
  if (!apiKey) throw new Error("STRIPE_SECRET_KEY is not configured.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STRIPE_TIMEOUT_MS);
  let response;
  try {
    const body = params ? encodeForm(params).toString() : undefined;
    const url = `https://api.stripe.com/v1/${path}${method === "GET" && body ? `?${body}` : ""}`;
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(method === "GET" ? {} : { "Content-Type": "application/x-www-form-urlencoded" }),
      },
      body: method === "GET" ? undefined : body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`Stripe refused it: ${data?.error?.message || `HTTP ${response.status}`}`);
  }
  return data;
}

/** Dollars (1.5) to cents (150), refusing anything that is not a positive amount. */
export function toCents(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) throw new Error("Price must be a positive amount, e.g. 1.50.");
  const cents = Math.round(n * 100);
  if (Math.abs(cents - n * 100) > 1e-6) throw new Error("Price can have at most two decimal places.");
  return cents;
}

/** Product metadata fields the storefront reads (see getWebstoreItems). */
export function productMetadata({ purchaseLimit, giftable, category, printifyProductId, printifyVariantId, printifyQuantity } = {}) {
  const meta = {};
  if (purchaseLimit !== undefined) meta.purchase_limit = purchaseLimit ? String(purchaseLimit) : null;
  if (giftable !== undefined) meta.giftable = giftable ? null : "false";
  if (category !== undefined) meta.category = category || null;
  if (printifyProductId !== undefined) {
    meta.fulfillment = printifyProductId ? "printify" : null;
    meta.printify_product_id = printifyProductId || null;
  }
  if (printifyVariantId !== undefined) meta.printify_variant_id = printifyVariantId ? String(printifyVariantId) : null;
  if (printifyQuantity !== undefined) meta.printify_quantity = printifyQuantity ? String(printifyQuantity) : null;
  return meta;
}

export async function createProduct({ name, description, imageUrl, images, unitAmount, currency, interval, metadata }) {
  const resolvedImages = Array.isArray(images) && images.length ? images : imageUrl ? [imageUrl] : undefined;
  const product = await stripeRequest("POST", "products", {
    name,
    description: description || undefined,
    images: resolvedImages,
    metadata: Object.keys(metadata || {}).length ? metadata : undefined,
    default_price_data: {
      unit_amount: unitAmount,
      currency,
      recurring: interval ? { interval } : undefined,
    },
  });
  return { product, priceId: typeof product.default_price === "string" ? product.default_price : product.default_price?.id };
}

export function updateProduct(productId, fields) {
  return stripeRequest("POST", `products/${encodeURIComponent(productId)}`, fields);
}

/**
 * Change a price. `copyConfig(oldPriceId, newPriceId)` copies the commands and
 * storefront settings in the database; it runs while the new price is still
 * inactive, so a failure there leaves the storefront as it was.
 */
export async function changePrice(oldPriceId, unitAmount, copyConfig) {
  const old = await stripeRequest("GET", `prices/${encodeURIComponent(oldPriceId)}`, { expand: ["currency_options"] });
  if (!old?.id) throw new Error(`No Stripe price ${oldPriceId}.`);
  if (old.unit_amount === unitAmount) return { unchanged: true, priceId: old.id };
  const extraCurrencies = Object.keys(old.currency_options || {}).filter((c) => c !== old.currency);
  if (extraCurrencies.length) {
    throw new Error(`This price also charges in ${extraCurrencies.join(", ")}. Change it in Stripe so those amounts are set too.`);
  }
  if (old.billing_scheme && old.billing_scheme !== "per_unit") {
    throw new Error("This price uses tiered billing. Change it in Stripe.");
  }

  const productId = typeof old.product === "string" ? old.product : old.product?.id;
  const created = await stripeRequest("POST", "prices", {
    product: productId,
    unit_amount: unitAmount,
    currency: old.currency,
    active: false,
    nickname: old.nickname || undefined,
    tax_behavior: old.tax_behavior && old.tax_behavior !== "unspecified" ? old.tax_behavior : undefined,
    recurring: old.recurring
      ? { interval: old.recurring.interval, interval_count: old.recurring.interval_count }
      : undefined,
    metadata: Object.keys(old.metadata || {}).length ? old.metadata : undefined,
  });

  const copied = await copyConfig(old.id, created.id);
  await stripeRequest("POST", `prices/${encodeURIComponent(created.id)}`, { active: true });

  const product = await stripeRequest("GET", `products/${encodeURIComponent(productId)}`);
  if (product.default_price === old.id) {
    // Stripe will not archive a product's default price, so move it first.
    await updateProduct(productId, { default_price: created.id });
  }
  await stripeRequest("POST", `prices/${encodeURIComponent(old.id)}`, { active: false });
  return { priceId: created.id, oldPriceId: old.id, oldAmount: old.unit_amount, currency: old.currency, copied };
}
