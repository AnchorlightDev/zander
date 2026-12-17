/**
 * lib/ticketCategoryAccess.mjs
 *
 * Which support ticket categories a staff member may see. Each category is
 * guarded by `zander.web.tickets.<slug>`, where the slug is derived from the
 * category name (supportTicketCategories has no slug column). The dashboard
 * and the public /support/ticket pages must agree on this, so both use it.
 */

import { hasPermission } from "./discord/permissions.mjs";

/** Slugify a category name the way the ticket permission nodes are written. */
export function slugifyCategoryName(name, fallback = "") {
  const source = name || fallback;
  return String(source)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/(^-|-$)/g, "");
}

/** The permission slug for a category row ("" when there is no category). */
export function ticketCategorySlug(category) {
  if (!category) return "";
  if (category.slug) return category.slug;
  return slugifyCategoryName(category.name, `category-${category.categoryId}`);
}

/**
 * True when `permissions` grant access to tickets in `category`: the
 * category's own node, or the zander.web.tickets.* wildcard (which also
 * covers tickets with no category).
 */
export function canAccessTicketCategory(permissions, category) {
  const list = Array.isArray(permissions) ? permissions : [];
  if (hasPermission(list, "zander.web.tickets.*")) return true;
  const slug = ticketCategorySlug(category);
  if (!slug) return false;
  return hasPermission(list, `zander.web.tickets.${slug}`);
}
