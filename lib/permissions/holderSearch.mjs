/**
 * lib/permissions/holderSearch.mjs
 *
 * Pure matching for "who holds this permission?" over LuckPerms rows (no DB
 * import, so it is unit-testable). The MCP tool permissions_find_holders
 * (lib/mcp/tools/ranks.mjs) loads the rows and calls these.
 *
 * A query is either one node ("edeneffects.pet.fox") or everything under a
 * prefix ("edeneffects.*"). A row matches when it IS that node (or sits under
 * the prefix), or when it is a wildcard that grants it: "*", or an ancestor
 * such as "edeneffects.*" or "edeneffects.pet.*".
 */

/** Parse a query into { mode, node | prefix }. Throws on an unusable one. */
export function parseQuery(raw) {
  const q = String(raw ?? "").trim().toLowerCase();
  if (!q || q === "*") throw new Error('Give a permission node like "edeneffects.pet.fox", or a prefix like "edeneffects.*".');
  if (!/^[a-z0-9_.*-]+$/.test(q)) throw new Error(`"${raw}" is not a permission node.`);
  if (q.endsWith(".*")) return { mode: "prefix", prefix: q.slice(0, -1) }; // keeps the trailing dot
  if (q.includes("*")) throw new Error('Only a trailing ".*" is supported, e.g. "edeneffects.*".');
  return { mode: "node", node: q };
}

/** The wildcard nodes that would grant `node`: "*", "a.*", "a.b.*", ... */
function grantingWildcards(node) {
  const parts = node.split(".");
  const out = ["*"];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join(".") + ".*");
  return out;
}

/**
 * How a permission row relates to the query: "match" (the node itself, or one
 * under the prefix), "wildcard" (grants it through a wildcard), or null.
 */
export function classify(permission, query) {
  const p = String(permission || "").toLowerCase();
  if (!p || p.startsWith("group.")) return null;
  if (query.mode === "node") {
    if (p === query.node) return "match";
    return grantingWildcards(query.node).includes(p) ? "wildcard" : null;
  }
  // prefix mode: "edeneffects." matches the prefix's own node, anything under
  // it, and wildcards at or above it.
  const base = query.prefix.slice(0, -1); // "edeneffects"
  if (p === base || p.startsWith(query.prefix)) return p.endsWith("*") ? "wildcard" : "match";
  return grantingWildcards(base).includes(p) ? "wildcard" : null;
}

/** SQL LIKE patterns that cover every row classify() could accept. */
export function candidatePatterns(query) {
  const base = query.mode === "node" ? query.node : query.prefix.slice(0, -1);
  return { prefixLike: (query.mode === "node" ? base : query.prefix).replace(/[\\%_]/g, (c) => "\\" + c) + "%", base };
}

/**
 * Groups that hold the permission, directly or by inheriting a group that
 * does. groupRows: active { name, permission, value } rows of
 * luckperms_group_permissions (matching nodes and group.* inheritance rows).
 *
 * Returns Map<group, { nodes: [{permission, value, kind}], via: group|null }>.
 * A group whose only matching rows are negated (value 0) is reported with
 * those rows but does not pass the grant on to groups that inherit it.
 */
export function findGrantingGroups(query, groupRows) {
  const groups = new Map();
  for (const row of groupRows) {
    const kind = classify(row.permission, query);
    if (!kind) continue;
    const name = String(row.name).toLowerCase();
    if (!groups.has(name)) groups.set(name, { nodes: [], via: null });
    groups.get(name).nodes.push({ permission: row.permission, value: Boolean(Number(row.value)), kind, server: row.server, world: row.world });
  }
  const grants = (g) => g.via !== null || g.nodes.some((n) => n.value);

  // Follow inheritance: a group with "group.<x>" inherits x's grant.
  const parents = new Map(); // child -> [parent]
  for (const row of groupRows) {
    const p = String(row.permission || "").toLowerCase();
    if (!p.startsWith("group.") || !Number(row.value)) continue;
    const child = String(row.name).toLowerCase();
    if (!parents.has(child)) parents.set(child, []);
    parents.get(child).push(p.slice("group.".length));
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [child, list] of parents) {
      const existing = groups.get(child);
      if (existing && grants(existing)) continue;
      const parent = list.find((name) => groups.has(name) && grants(groups.get(name)));
      if (!parent) continue;
      if (existing) existing.via = parent;
      else groups.set(child, { nodes: [], via: parent });
      changed = true;
    }
  }
  return groups;
}

/** Group names whose members end up holding the permission. */
export function grantingGroupNames(groups) {
  return [...groups].filter(([, g]) => g.via !== null || g.nodes.some((n) => n.value)).map(([name]) => name);
}

/** Readable context ("server=events, world=spawn") or undefined for global rows. */
export function contextLabel(row) {
  const parts = [];
  if (row.server && String(row.server).toLowerCase() !== "global") parts.push(`server=${row.server}`);
  if (row.world && String(row.world).toLowerCase() !== "global") parts.push(`world=${row.world}`);
  return parts.length ? parts.join(", ") : undefined;
}
