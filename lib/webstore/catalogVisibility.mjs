/**
 * lib/webstore/catalogVisibility.mjs
 *
 * The rules deciding what the public /ranks page may show, and how the catalog
 * is grouped into categories.
 *
 * Imports nothing -- no database, no config -- so the rules can be tested
 * directly. Getting this wrong leaks an unfinished product onto a public page,
 * which is not the kind of bug you want to find out about from a customer.
 *
 * Three things decide a product's fate: its own `visible`, the `visible` of
 * the category holding it, and its availability window (availableFrom /
 * availableUntil). They are ANDed, so hiding a category stages the whole
 * section at once without touching each product, and a time-limited item
 * drops off automatically when its window closes.
 */

/**
 * MySQL hands TINYINT(1) back as 1/0, a driver may give true/false, and a row
 * selected before this column existed gives undefined. Absent means "not
 * hidden" -- the column is NOT NULL DEFAULT 1, so a query that forgets to
 * select it must not blank the store.
 */
function flagIsSet(value) {
  if (value === undefined || value === null) return true;
  return !(value === 0 || value === false || value === "0" || value === "");
}

/** Is this product itself published? Ignores the category it sits in. */
export function isProductVisible(entry) {
  return flagIsSet(entry?.visible);
}

/** Is the category holding this product published? */
export function isCategoryVisible(entry) {
  return flagIsSet(entry?.categoryVisible);
}

/**
 * Is the product within its availability window right now?
 *
 * A product with no availableFrom/availableUntil is always available. When
 * either is set the product is only available between those timestamps. This
 * lets staff put items on sale for a fixed period ("available for 2 weeks").
 *
 * @param {object} entry        a product row carrying availableFrom/availableUntil
 * @param {Date}   [now=new Date()]  injectable for testing
 */
export function isWithinAvailability(entry, now) {
  if (!entry) return true;
  const ts = (now || new Date()).getTime();
  if (entry.availableFrom) {
    const from = entry.availableFrom instanceof Date ? entry.availableFrom : new Date(entry.availableFrom);
    if (!isNaN(from.getTime()) && ts < from.getTime()) return false;
  }
  if (entry.availableUntil) {
    const until = entry.availableUntil instanceof Date ? entry.availableUntil : new Date(entry.availableUntil);
    if (!isNaN(until.getTime()) && ts >= until.getTime()) return false;
  }
  return true;
}

/**
 * May the public see this product? The product and its category must be
 * visible, and the product must be within its availability window.
 */
export function isPubliclyVisible(entry) {
  return isProductVisible(entry) && isCategoryVisible(entry) && isWithinAvailability(entry);
}

function compareCategories(a, b) {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return String(a.displayName).localeCompare(String(b.displayName));
}

function compareProducts(a, b) {
  const ao = Number(a.sortOrder) || 0;
  const bo = Number(b.sortOrder) || 0;
  if (ao !== bo) return ao - bo;
  return String(a.displayName || "").localeCompare(String(b.displayName || ""));
}

/**
 * Group catalog rows into categories.
 *
 * @param {Array<object>} entries  rows carrying categoryId/categoryName/
 *                                 categoryVisible/categorySortOrder
 * @param {object}  [options]
 * @param {boolean} [options.publicOnly=false]  drop anything the public may not
 *                  see, and drop categories left with no products
 * @returns {Array<{ id: number|null, displayName: string, visible: boolean,
 *                   sortOrder: number, packages: Array<object> }>}
 *
 * The `displayName` + `packages` shape is what views/ranks.ejs and
 * lib/seo/rankSchema.js already consume -- do not rename them without changing
 * both.
 */
export function groupByCategory(entries, { publicOnly = false } = {}) {
  const rows = Array.isArray(entries) ? entries : [];
  const byId = new Map();

  for (const entry of rows) {
    if (!entry) continue;
    if (publicOnly && !isPubliclyVisible(entry)) continue;

    // Rows with no category still have to land somewhere rather than be
    // silently dropped; the migration backfills these, but a row inserted by
    // hand could still arrive without one.
    const key = entry.categoryId ?? `name:${entry.categoryName ?? "Uncategorised"}`;

    if (!byId.has(key)) {
      byId.set(key, {
        id: entry.categoryId ?? null,
        displayName: entry.categoryName ?? "Uncategorised",
        visible: isCategoryVisible(entry),
        sortOrder: Number(entry.categorySortOrder) || 0,
        packages: [],
      });
    }
    byId.get(key).packages.push(entry);
  }

  const groups = [...byId.values()];
  for (const group of groups) group.packages.sort(compareProducts);
  return groups.sort(compareCategories);
}

/**
 * Can the given viewer see a rank-restricted item?
 *
 * @param {string[]} requiredRanks  slugs the item requires (empty = no restriction)
 * @param {string[]} viewerRanks    slugs the viewer holds (empty = logged out / no ranks)
 * @returns {boolean}
 */
export function viewerMeetsRankRequirement(requiredRanks, viewerRanks) {
  if (!requiredRanks || requiredRanks.length === 0) return true;
  if (!viewerRanks || viewerRanks.length === 0) return false;
  const held = new Set(viewerRanks.map((s) => String(s).toLowerCase()));
  return requiredRanks.some((slug) => held.has(String(slug).toLowerCase()));
}

/**
 * Attach local settings to the live Stripe item list.
 *
 * The /webstore storefront builds itself from Stripe, so there is no local row
 * per product -- webstoreItemSettings supplies the category and the visibility
 * flag, keyed by Stripe price ID. A price with no settings row keeps the
 * behaviour it had before the table existed: visible, uncategorised.
 *
 * Returns items shaped the way groupByCategory expects, so the storefront can
 * group and filter them exactly like the rank catalog.
 *
 * @param {Array<object>} items       from getWebstoreItems()
 * @param {Array<object>} settings    webstoreItemSettings rows
 * @param {Array<object>} categories  webstoreCategories rows
 * @param {Map<string,string[]>} [rankAccessMap]  from getAllItemRankAccess()
 */
export function applyItemSettings(items, settings, categories, rankAccessMap) {
  const settingsByPrice = new Map(
    (Array.isArray(settings) ? settings : [])
      .filter(Boolean)
      .map((s) => [String(s.stripePriceId), s])
  );
  const categoryById = new Map(
    (Array.isArray(categories) ? categories : [])
      .filter(Boolean)
      .map((c) => [c.id, c])
  );

  const rankAccess = rankAccessMap instanceof Map ? rankAccessMap : new Map();

  return (Array.isArray(items) ? items : []).filter(Boolean).map((item) => {
    const setting = settingsByPrice.get(String(item.stripePriceId));
    const category = setting && setting.categoryId != null
      ? categoryById.get(setting.categoryId)
      : null;

    return {
      ...item,
      visible: setting ? flagIsSet(setting.visible) : true,
      categoryId: category ? category.id : null,
      categoryName: category ? category.name : null,
      categoryVisible: category ? flagIsSet(category.visible) : true,
      categorySortOrder: category ? Number(category.sortOrder) || 0 : 0,
      sortOrder: setting && setting.sortOrder != null
        ? Number(setting.sortOrder) || 0
        : Number(item.sortKey) || 0,
      availableFrom: setting?.availableFrom || null,
      availableUntil: setting?.availableUntil || null,
      requiredRanks: rankAccess.get(String(item.stripePriceId)) || [],
    };
  });
}

/**
 * Merge in categories that currently hold no products.
 *
 * The dashboard has to list an empty category -- you cannot put the first
 * product into one you cannot see. The public page never calls this.
 */
export function withEmptyCategories(groups, categories) {
  const present = new Set(groups.map((g) => g.id).filter((id) => id !== null));
  const extra = (Array.isArray(categories) ? categories : [])
    .filter((c) => c && !present.has(c.id))
    .map((c) => ({
      id: c.id,
      displayName: c.name,
      visible: flagIsSet(c.visible),
      sortOrder: Number(c.sortOrder) || 0,
      packages: [],
    }));

  return [...groups, ...extra].sort(compareCategories);
}
