/**
 * lib/mcp/tools/webstore.mjs
 *
 * Webstore tools. Reading (products, purchases) needs zander.web.webstore;
 * creating and editing products and their commands needs
 * zander.web.webstore.manage, as on the dashboard.
 *
 * Products live in Stripe (lib/webstore/stripeAdmin.mjs writes them); their
 * category, visibility and order live in webstoreItemSettings and their
 * grant/revoke commands in webstoreStripeCommands, both keyed by Stripe price
 * id. Refunds and grants stay on the website.
 */

import db from "../../../controllers/databaseController.js";
import {
  getWebstoreItems,
  getPurchaseHistory,
  getCommandById,
  createCommand,
  updateCommand,
  deleteCommand,
  copyPriceConfiguration,
  invalidateStripeCatalogCache,
} from "../../../controllers/webstoreController.js";
import { getAllCategories } from "../../../controllers/webstoreCategoryController.js";
import { getAllItemSettings, getItemSettings, upsertItemSettings, getAllItemRankAccess, setItemRankAccess } from "../../../controllers/webstoreItemSettingsController.js";
import { applyItemSettings } from "../../webstore/catalogVisibility.mjs";
import { createProduct, updateProduct, changePrice, toCents, productMetadata } from "../../webstore/stripeAdmin.mjs";
import { isPrintifyConfigured, listProducts as listPrintifyProducts, getProduct as getPrintifyProduct } from "../../printify/client.mjs";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { compact, requireAny } from "./helpers.mjs";

const NODE = ["zander.web.webstore", "zander.web.webstore.*"];
const MANAGE = ["zander.web.webstore.manage", "zander.web.webstore.*"];

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

function money(cents) {
  if (cents === null || cents === undefined) return undefined;
  return Number((Number(cents) / 100).toFixed(2));
}

function purchaseView(p) {
  return compact({
    purchaseId: p.purchaseId,
    item: p.itemName,
    type: p.purchaseType || undefined,
    recipient: p.recipientMinecraftUsername || undefined,
    purchaser: p.purchaserMinecraftUsername || undefined,
    amount: money(p.amountCents),
    currency: p.currency || undefined,
    gift: p.isGift ? true : undefined,
    status: p.status,
    at: p.createdAt,
  });
}

/** Every live product with its storefront settings applied. */
async function loadCatalogue() {
  invalidateStripeCatalogCache();
  const [items, settings, categories, rankAccessMap] = await Promise.all([
    getWebstoreItems(), getAllItemSettings(), getAllCategories(), getAllItemRankAccess().catch(() => new Map()),
  ]);
  return { products: applyItemSettings(items, settings, categories, rankAccessMap), categories };
}

/** Find one product by price id, product id or name. */
export function findProduct(products, ref) {
  const key = String(ref ?? "").trim();
  if (!key) throw new ToolError("Say which product: its id (price_... or prod_...) or its name.");
  const byId = products.filter((p) => p.stripePriceId === key || p.stripeProductId === key);
  if (byId.length === 1) return byId[0];
  if (byId.length > 1) throw new ToolError(`${key} has several prices: ${byId.map((p) => p.stripePriceId).join(", ")}. Use a price id.`);
  const lower = key.toLowerCase();
  const exact = products.filter((p) => String(p.displayName).toLowerCase() === lower);
  if (exact.length === 1) return exact[0];
  const partial = exact.length ? exact : products.filter((p) => String(p.displayName).toLowerCase().includes(lower));
  if (partial.length === 1) return partial[0];
  if (!partial.length) throw new ToolError(`No live product matches "${key}". webstore_products lists them.`);
  throw new ToolError(`"${key}" matches several products: ${partial.slice(0, 10).map((p) => `${p.displayName} (${p.stripePriceId})`).join(", ")}.`);
}

/** A category id from a name or id; null clears it. */
export function resolveCategory(categories, ref) {
  if (ref === null || ref === "") return null;
  const key = String(ref).trim();
  const found = categories.find((c) => String(c.id) === key) || categories.find((c) => c.name.toLowerCase() === key.toLowerCase());
  if (!found) {
    throw new ToolError(`No webstore category "${key}". Categories: ${categories.map((c) => c.name).join(", ") || "none"}. Create one on the dashboard first.`);
  }
  return found.id;
}

function productView(p, { detail = false } = {}) {
  return compact({
    id: p.stripePriceId,
    productId: p.stripeProductId || undefined,
    name: p.displayName,
    price: money(p.priceCents),
    currency: p.currency || undefined,
    type: p.purchaseType,
    category: p.categoryName || undefined,
    visible: p.visible && p.categoryVisible,
    hiddenReason: !p.visible ? "product hidden" : !p.categoryVisible ? "category hidden" : undefined,
    sortOrder: p.sortOrder,
    giftable: p.giftable,
    purchaseLimit: p.purchaseLimit || undefined,
    physical: p.fulfillmentType === "printify" ? true : undefined,
    printify: detail && p.printify ? compact({
      productId: p.printify.productId,
      variantId: p.printify.variantId,
      quantity: p.printify.quantity,
    }) : undefined,
    availableFrom: p.availableFrom || undefined,
    availableUntil: p.availableUntil || undefined,
    requiredRanks: p.requiredRanks?.length ? p.requiredRanks : undefined,
    grantCommands: detail ? undefined : p.grantCommands?.length || 0,
    revokeCommands: detail ? undefined : p.revokeCommands?.length || 0,
    description: detail ? p.description || undefined : undefined,
    imageUrl: detail ? p.imageUrl || undefined : undefined,
    images: detail && p.images?.length > 1 ? p.images : undefined,
  });
}

async function commandsFor(priceId) {
  const rows = await query(
    `SELECT commandId, action, commandType, commandTemplate, serverSlug, sortOrder
       FROM webstoreStripeCommands WHERE stripePriceId = ? ORDER BY action ASC, sortOrder ASC, commandId ASC`,
    [priceId]
  );
  return rows.map((c) =>
    compact({
      commandId: c.commandId,
      action: c.action,
      type: c.commandType || "minecraft",
      command: c.commandTemplate,
      server: c.serverSlug || undefined,
      sortOrder: c.sortOrder || undefined,
    })
  );
}

const COMMAND_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["grant", "revoke"], description: "grant runs on purchase; revoke on refund or subscription end." },
    type: { type: "string", enum: ["minecraft", "discord_role"], description: "Default minecraft. For discord_role, command is the role id." },
    command: {
      type: "string",
      description: "Console command without the slash. Placeholders: {{ username }}, {{ uuid }}, {{ purchaserUsername }}, {{ purchaseId }}, {{ itemSlug }}, {{ isGift }}.",
    },
    server: { type: "string", description: "Optional server slug to run it on." },
    sortOrder: { type: "integer" },
  },
  required: ["action", "command"],
};

function commandFields(c) {
  const action = c.action === "revoke" ? "revoke" : c.action === "grant" ? "grant" : null;
  if (!action) throw new ToolError('A command\'s action must be "grant" or "revoke".');
  const commandType = c.type === "discord_role" ? "discord_role" : "minecraft";
  const commandTemplate = String(c.command || "").trim().replace(/^\//, "");
  if (!commandTemplate) throw new ToolError("A command needs its text.");
  if (commandType === "discord_role" && !/^\d{5,25}$/.test(commandTemplate)) {
    throw new ToolError("A discord_role command is the role's numeric id.");
  }
  return { action, commandType, commandTemplate, serverSlug: c.server || null, sortOrder: c.sortOrder ?? 0 };
}

function log(ctx, message) {
  return generateLog(ctx.user.userId, "SUCCESS", "WEBSTORE", `${message} (MCP)`).catch(() => {});
}

const PRODUCT_FIELDS = {
  description: { type: "string", description: "Product description. Empty string clears it." },
  imageUrl: { type: "string", description: "Single image URL (https). Use 'images' for multiple. Empty string clears it." },
  images: { type: "array", items: { type: "string" }, description: "Image URLs (https), up to 8. Overrides imageUrl. For Printify products, images are auto-pulled if omitted." },
  category: { type: "string", description: "Webstore category name or id; an empty string clears it." },
  visible: { type: "boolean", description: "Whether the public storefront lists it." },
  sortOrder: { type: "integer", description: "Order within its category (lower first)." },
  purchaseLimit: { type: "integer", minimum: 0, description: "Times one account can buy it; 0 means unlimited." },
  giftable: { type: "boolean", description: "Whether it can be bought as a gift (default true)." },
  availableFrom: { type: "string", description: "ISO 8601 datetime: product becomes available. Null or empty clears it (available immediately)." },
  availableUntil: { type: "string", description: "ISO 8601 datetime: product stops being available. Null or empty clears it (available indefinitely)." },
  requiredRanks: { type: "array", items: { type: "string" }, description: "LuckPerms rank slugs that can see/buy this product. Empty array clears the restriction (everyone can buy)." },
  printifyProductId: { type: "string", description: "Printify product ID. Setting this marks the item as a physical Printify item. Empty string clears it (back to digital)." },
  printifyVariantId: { type: "string", description: "Printify variant ID. Required with printifyProductId." },
  printifyQuantity: { type: "integer", minimum: 1, description: "Quantity per order (default 1)." },
};

export const webstoreTools = [
  {
    name: "webstore_products",
    title: "List storefront products",
    feature: "webstore",
    permission: NODE,
    description:
      "Live webstore products with their id (Stripe price id), price, category, visibility, order and how many grant/revoke commands they run. Hidden products are included and marked.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "Only products in this category (name)." },
        search: { type: "string", description: "Only products whose name contains this." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ category, search } = {}, ctx) {
      requireAny(ctx.user, NODE, "view the webstore");
      const { products } = await loadCatalogue();
      return products
        .filter((p) => !category || String(p.categoryName || "").toLowerCase() === String(category).toLowerCase())
        .filter((p) => !search || String(p.displayName).toLowerCase().includes(String(search).toLowerCase()))
        .sort((a, b) => String(a.categoryName || "").localeCompare(String(b.categoryName || "")) || a.sortOrder - b.sortOrder)
        .map((p) => productView(p));
    },
  },
  {
    name: "webstore_get_product",
    title: "Get a webstore product",
    feature: "webstore",
    permission: NODE,
    description: "One product in full: description, image, settings and its grant/revoke commands (with commandId).",
    inputSchema: {
      type: "object",
      properties: { product: { type: "string", description: "Price id, product id or name." } },
      required: ["product"],
    },
    annotations: { readOnlyHint: true },
    async handler({ product }, ctx) {
      requireAny(ctx.user, NODE, "view the webstore");
      const { products } = await loadCatalogue();
      const p = findProduct(products, product);
      return { ...productView(p, { detail: true }), commands: await commandsFor(p.stripePriceId) };
    },
  },
  {
    name: "webstore_create_product",
    title: "Create a webstore product",
    feature: "webstore",
    permission: MANAGE,
    description:
      "Create a product in Stripe with its price, storefront settings and grant/revoke commands. It starts hidden unless visible is true, so commands can be checked first. Confirm the name, price and commands with the user first.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        price: { type: "number", description: "Amount in the currency's main unit, e.g. 1.50." },
        currency: { type: "string", description: "Three-letter code. Defaults to the currency most products use." },
        interval: { type: "string", enum: ["month", "year"], description: "Makes it a subscription." },
        ...PRODUCT_FIELDS,
        commands: { type: "array", items: COMMAND_SCHEMA },
      },
      required: ["name", "price"],
    },
    async handler(args, ctx) {
      requireAny(ctx.user, MANAGE, "manage the webstore");
      const name = String(args.name || "").trim();
      if (!name) throw new ToolError("A product needs a name.");
      let unitAmount;
      try {
        unitAmount = toCents(args.price);
      } catch (err) {
        throw new ToolError(err.message);
      }
      const commands = (args.commands || []).map(commandFields);
      const { products, categories } = await loadCatalogue();
      const categoryId = args.category === undefined ? null : resolveCategory(categories, args.category);

      let currency = String(args.currency || "").trim().toLowerCase();
      if (!currency) {
        const counts = {};
        for (const p of products) counts[p.currency] = (counts[p.currency] || 0) + 1;
        currency = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
        if (!currency) throw new ToolError("Say which currency, e.g. aud.");
      }
      if (!/^[a-z]{3}$/.test(currency)) throw new ToolError("Currency is a three-letter code, e.g. aud.");

      let images = Array.isArray(args.images) ? args.images.filter(Boolean) : args.imageUrl ? [args.imageUrl] : [];
      if (!images.length && args.printifyProductId && isPrintifyConfigured()) {
        try {
          const pf = await getPrintifyProduct(args.printifyProductId);
          images = (pf.images || []).map((img) => img.src).filter(Boolean).slice(0, 8);
        } catch { /* Printify fetch failed, continue without images */ }
      }

      let created;
      try {
        created = await createProduct({
          name,
          description: args.description,
          images: images.length ? images : undefined,
          unitAmount,
          currency,
          interval: args.interval,
          metadata: productMetadata({
            purchaseLimit: args.purchaseLimit || undefined,
            giftable: args.giftable === false ? false : undefined,
            printifyProductId: args.printifyProductId,
            printifyVariantId: args.printifyVariantId,
            printifyQuantity: args.printifyQuantity,
          }),
        });
      } catch (err) {
        throw new ToolError(err.message);
      }
      const priceId = created.priceId;
      await upsertItemSettings(priceId, {
        categoryId,
        visible: args.visible === true,
        sortOrder: args.sortOrder ?? 0,
        availableFrom: args.availableFrom || null,
        availableUntil: args.availableUntil || null,
      });
      if (Array.isArray(args.requiredRanks)) await setItemRankAccess(priceId, args.requiredRanks);
      for (const c of commands) await createCommand({ stripePriceId: priceId, ...c });
      invalidateStripeCatalogCache();
      await log(ctx, `Created webstore product ${name} (${priceId})`);
      return {
        id: priceId,
        productId: created.product.id,
        name,
        price: money(unitAmount),
        currency,
        visible: args.visible === true,
        requiredRanks: args.requiredRanks?.length ? args.requiredRanks : undefined,
        commands: await commandsFor(priceId),
        note: args.visible === true ? undefined : "Hidden from the storefront until you set visible: true.",
      };
    },
  },
  {
    name: "webstore_update_product",
    title: "Edit a webstore product",
    feature: "webstore",
    permission: MANAGE,
    description:
      "Edit a product: name, description, image, price, category, visibility, order, purchase limit or gifting. Only the fields given change. A price change makes a new Stripe price (prices cannot be edited), moves its commands, settings, rank catalogue entries and scheduled show/hide steps over, and archives the old one, so the product's id changes; earlier purchases are unaffected. Confirm a price change with the user first.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: "object",
      properties: {
        product: { type: "string", description: "Price id, product id or name." },
        name: { type: "string" },
        price: { type: "number", description: "New amount, e.g. 1.50, in the product's currency." },
        ...PRODUCT_FIELDS,
      },
      required: ["product"],
    },
    async handler(args, ctx) {
      requireAny(ctx.user, MANAGE, "manage the webstore");
      const { products, categories } = await loadCatalogue();
      const p = findProduct(products, args.product);
      const changes = [];

      // Settings first: they are the cheapest to get wrong, so check them
      // before anything is written to Stripe.
      const settingsChange = args.category !== undefined || args.visible !== undefined || args.sortOrder !== undefined || args.availableFrom !== undefined || args.availableUntil !== undefined;
      const categoryId = args.category !== undefined ? resolveCategory(categories, args.category) : undefined;
      let unitAmount;
      if (args.price !== undefined) {
        try {
          unitAmount = toCents(args.price);
        } catch (err) {
          throw new ToolError(err.message);
        }
      }

      let resolvedImages;
      if (Array.isArray(args.images)) {
        resolvedImages = args.images.filter(Boolean);
        if (!resolvedImages.length) resolvedImages = null;
      } else if (args.imageUrl !== undefined) {
        resolvedImages = args.imageUrl ? [args.imageUrl] : null;
      } else if (args.printifyProductId && isPrintifyConfigured()) {
        try {
          const pf = await getPrintifyProduct(args.printifyProductId);
          resolvedImages = (pf.images || []).map((img) => img.src).filter(Boolean).slice(0, 8);
          if (!resolvedImages.length) resolvedImages = undefined;
        } catch { resolvedImages = undefined; }
      }
      const productFields = compact({
        name: args.name !== undefined ? String(args.name).trim() || undefined : undefined,
        description: args.description !== undefined ? args.description || null : undefined,
        images: resolvedImages,
      });
      const metadata = productMetadata({
        purchaseLimit: args.purchaseLimit,
        giftable: args.giftable,
        printifyProductId: args.printifyProductId,
        printifyVariantId: args.printifyVariantId,
        printifyQuantity: args.printifyQuantity,
      });
      if (Object.keys(metadata).length) productFields.metadata = metadata;
      if (Object.keys(productFields).length) {
        if (!p.stripeProductId) throw new ToolError("Couldn't find this price's Stripe product.");
        try {
          await updateProduct(p.stripeProductId, productFields);
        } catch (err) {
          throw new ToolError(err.message);
        }
        changes.push(...Object.keys(productFields).filter((k) => k !== "metadata"), ...Object.keys(metadata));
      }

      let priceId = p.stripePriceId;
      let priceNote;
      if (unitAmount !== undefined) {
        try {
          const result = await changePrice(p.stripePriceId, unitAmount, copyPriceConfiguration);
          if (!result.unchanged) {
            priceId = result.priceId;
            changes.push("price");
            const c = result.copied || {};
            priceNote =
              `Price ${money(result.oldAmount)} -> ${money(unitAmount)} ${String(result.currency).toUpperCase()}. ` +
              `New id ${priceId}; ${p.stripePriceId} is archived. Moved over: ${c.commandsCopied || 0} command(s), ` +
              `${c.rankCatalogEntries || 0} rank catalogue entr(ies), ${c.scheduledSteps || 0} scheduled show/hide step(s).`;
          }
        } catch (err) {
          throw new ToolError(err.message);
        }
      }

      if (settingsChange) {
        const current = await getItemSettings(priceId);
        await upsertItemSettings(priceId, {
          categoryId: categoryId !== undefined ? categoryId : current?.categoryId ?? p.categoryId ?? null,
          visible: args.visible !== undefined ? args.visible : current ? current.visible : true,
          sortOrder: args.sortOrder !== undefined ? args.sortOrder : current?.sortOrder ?? 0,
          availableFrom: args.availableFrom !== undefined ? (args.availableFrom || null) : current?.availableFrom ?? null,
          availableUntil: args.availableUntil !== undefined ? (args.availableUntil || null) : current?.availableUntil ?? null,
        });
        if (args.category !== undefined) changes.push("category");
        if (args.visible !== undefined) changes.push("visible");
        if (args.sortOrder !== undefined) changes.push("sortOrder");
        if (args.availableFrom !== undefined) changes.push("availableFrom");
        if (args.availableUntil !== undefined) changes.push("availableUntil");
      }

      if (Array.isArray(args.requiredRanks)) {
        await setItemRankAccess(priceId, args.requiredRanks);
        changes.push("requiredRanks");
      }

      if (!changes.length) throw new ToolError("Nothing to change: give at least one field.");
      invalidateStripeCatalogCache();
      await log(ctx, `Edited webstore product ${p.displayName} (${priceId}): ${changes.join(", ")}`);

      const fresh = await loadCatalogue().catch(() => null);
      const updated = fresh?.products.find((x) => x.stripePriceId === priceId);
      return compact({
        changed: changes,
        priceNote,
        product: updated ? productView(updated, { detail: true }) : { id: priceId },
      });
    },
  },
  {
    name: "webstore_product_commands",
    title: "Edit a product's commands",
    feature: "webstore",
    permission: MANAGE,
    description:
      "Add, change or remove the grant/revoke commands a product runs. Use webstore_get_product for commandIds. Returns the product's commands afterwards. Confirm with the user first.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: "object",
      properties: {
        product: { type: "string", description: "Price id, product id or name." },
        add: { type: "array", items: COMMAND_SCHEMA },
        update: {
          type: "array",
          items: { ...COMMAND_SCHEMA, properties: { commandId: { type: "integer" }, ...COMMAND_SCHEMA.properties }, required: ["commandId", "action", "command"] },
        },
        remove: { type: "array", items: { type: "integer" }, description: "commandIds to delete." },
      },
      required: ["product"],
    },
    async handler({ product, add = [], update = [], remove = [] }, ctx) {
      requireAny(ctx.user, MANAGE, "manage the webstore");
      if (!add.length && !update.length && !remove.length) throw new ToolError("Give commands to add, update or remove.");
      const { products } = await loadCatalogue();
      const p = findProduct(products, product);

      const toAdd = add.map(commandFields);
      const toUpdate = update.map((c) => ({ commandId: Number(c.commandId), ...commandFields(c) }));
      for (const id of [...toUpdate.map((c) => c.commandId), ...remove.map(Number)]) {
        const existing = await getCommandById(id);
        if (!existing || existing.stripePriceId !== p.stripePriceId) {
          throw new ToolError(`Command ${id} doesn't belong to ${p.displayName}.`);
        }
      }

      for (const c of toAdd) await createCommand({ stripePriceId: p.stripePriceId, ...c });
      for (const { commandId, ...c } of toUpdate) await updateCommand(commandId, c);
      for (const id of remove) await deleteCommand(Number(id));
      invalidateStripeCatalogCache();
      await log(ctx, `Edited commands for ${p.displayName} (${p.stripePriceId}): +${toAdd.length} ~${toUpdate.length} -${remove.length}`);
      return { product: p.displayName, id: p.stripePriceId, commands: await commandsFor(p.stripePriceId) };
    },
  },
  {
    name: "webstore_recent_purchases",
    title: "Recent purchases",
    feature: "webstore",
    permission: NODE,
    description: "The most recent webstore purchases across the whole store, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", description: "Optional: only purchases in this status (e.g. completed)." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 25." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ status, limit }, ctx) {
      requireAny(ctx.user, NODE, "view the webstore");
      const params = [];
      let where = "";
      if (status) {
        where = "WHERE status = ?";
        params.push(status);
      }
      params.push(Math.min(Math.max(Number(limit) || 25, 1), 100));
      const rows = await query(
        `SELECT purchaseId, itemName, purchaseType, recipientMinecraftUsername, purchaserMinecraftUsername,
                amountCents, currency, isGift, status, createdAt
           FROM webstorePurchases ${where}
          ORDER BY createdAt DESC LIMIT ?`,
        params
      );
      return rows.map(purchaseView);
    },
  },
  {
    name: "webstore_user_purchases",
    title: "A member's purchases",
    feature: "webstore",
    permission: NODE,
    description: "One member's purchase history, by username. Newest first.",
    inputSchema: {
      type: "object",
      properties: {
        username: { type: "string", description: "Site/Minecraft username." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 20." },
      },
      required: ["username"],
    },
    annotations: { readOnlyHint: true },
    async handler({ username, limit }, ctx) {
      requireAny(ctx.user, NODE, "view the webstore");
      const rows = await query(
        // username is not unique: a placeholder row can share a real player's name.
        "SELECT userId FROM users WHERE LOWER(username) = LOWER(?) ORDER BY COALESCE(is_placeholder, 0) ASC, userId ASC LIMIT 1",
        [username]
      );
      if (!rows.length) throw new ToolError(`No member named "${username}".`);
      const history = await getPurchaseHistory(rows[0].userId, Math.min(Math.max(Number(limit) || 20, 1), 100), 0);
      return history.map(purchaseView);
    },
  },
  {
    name: "webstore_printify_products",
    title: "Browse Printify catalogue",
    feature: "webstore",
    permission: MANAGE,
    description:
      "List products in the connected Printify shop with their product and variant IDs, images and prices. Use this to find the IDs needed when creating a physical webstore product.",
    inputSchema: {
      type: "object",
      properties: {
        page: { type: "integer", minimum: 1, description: "Page number (default 1)." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Products per page (default 20)." },
        productId: { type: "string", description: "Fetch a single Printify product by ID for full variant detail." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ page, limit, productId } = {}, ctx) {
      requireAny(ctx.user, MANAGE, "manage the webstore");
      if (!isPrintifyConfigured()) throw new ToolError("Printify is not configured. Set PRINTIFY_API_TOKEN in .env.");

      if (productId) {
        const p = await getPrintifyProduct(productId);
        return {
          id: p.id,
          title: p.title,
          description: p.description || undefined,
          images: (p.images || []).map((img) => img.src),
          variants: (p.variants || []).map((v) => compact({
            id: v.id,
            title: v.title,
            priceCents: v.price,
            isEnabled: v.is_enabled,
          })),
        };
      }

      const result = await listPrintifyProducts({ page: page || 1, limit: Math.min(limit || 20, 50) });
      return {
        page: result.current_page,
        lastPage: result.last_page,
        total: result.total,
        products: (result.data || []).map((p) => compact({
          id: p.id,
          title: p.title,
          images: (p.images || []).slice(0, 1).map((img) => img.src),
          variantCount: (p.variants || []).length,
        })),
      };
    },
  },
];
