/**
 * lib/mcp/tools/webstore.mjs
 *
 * Read-only webstore tools, behind zander.web.webstore: the storefront
 * products, recent purchases across the store, and one member's purchase
 * history. Grants and refunds stay on the website, where Stripe is handled.
 */

import db from "../../../controllers/databaseController.js";
import { getWebstoreItems, getPurchaseHistory } from "../../../controllers/webstoreController.js";
import { ToolError } from "../protocol.mjs";
import { compact, requireAny } from "./helpers.mjs";

const NODE = ["zander.web.webstore", "zander.web.webstore.*"];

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

export const webstoreTools = [
  {
    name: "webstore_products",
    title: "List storefront products",
    feature: "webstore",
    permission: NODE,
    description: "The current storefront items with their slug, name and price.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      requireAny(ctx.user, NODE, "view the webstore");
      const items = await getWebstoreItems();
      return (items || []).map((i) =>
        compact({
          slug: i.slug,
          // getWebstoreItems returns displayName / stripeCategory.
          name: i.displayName || i.name,
          category: i.stripeCategory || i.category || undefined,
          priceCents: i.priceCents ?? i.amountCents ?? undefined,
          price: money(i.priceCents ?? i.amountCents),
          currency: i.currency || undefined,
        })
      );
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
];
