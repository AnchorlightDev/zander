/**
 * lib/mcp/tools/helpers.mjs
 *
 * Small helpers shared by the MCP tool modules.
 */

import { hasPermission } from "../../discord/permissions.mjs";
import { ToolError } from "../protocol.mjs";
import { callApi } from "../principal.mjs";

/** True if the caller holds any of `nodes`. */
export function holdsAny(user, nodes) {
  const permissions = user?.permissions || [];
  return [].concat(nodes).some((node) => hasPermission(permissions, node));
}

/** Throw a ToolError unless the caller holds any of `nodes`. */
export function requireAny(user, nodes, what = "do that") {
  if (!holdsAny(user, nodes)) {
    throw new ToolError(`You don't have permission to ${what} (needs ${[].concat(nodes).join(" or ")}).`);
  }
}

/**
 * Call an API route and unwrap Zander's `{ success, message, data }` shape,
 * turning a refusal into a ToolError the model can read and relay.
 */
export async function api(ctx, opts) {
  const { status, data } = await callApi(ctx.app, opts);
  if (status === 401 || status === 403 || !data || data.success === false) {
    throw new ToolError(data?.message || data?.content || `Zander refused the request (HTTP ${status}).`);
  }
  return data;
}

/** Remove undefined keys so partial updates only send what was given. */
export function compact(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

/** Absolute URL on the public site. */
export function siteUrl(path) {
  const base = (process.env.siteAddress || "").replace(/\/+$/, "");
  return `${base}${path}`;
}

/** Parse an ISO-8601 date-time, rejecting anything Date cannot read. */
export function parseDateTime(value, name) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ToolError(`"${name}" must be an ISO 8601 date-time, e.g. 2026-11-20T19:30:00+11:00.`);
  }
  return date;
}

/**
 * In-process idempotency cache: maps a client-supplied key to the result of a
 * prior create call. Keys expire after 10 minutes. A match means "this create
 * already ran, return the same result."
 */
const idempotencyCache = new Map();
const IDEMPOTENCY_TTL = 10 * 60 * 1000;

/**
 * Who a key belongs to: the caller and the tool. Without it, a second person
 * (or a second tool) sending the same key would be handed the first result.
 */
export function idempotencyScope(ctx, toolName) {
  return `${ctx?.user?.userId ?? ""}:${toolName}`;
}

const scopedKey = (key, scope) => `${scope}\u0000${key}`;

export function checkIdempotency(key, scope = "") {
  if (!key) return null;
  const cacheKey = scopedKey(key, scope);
  const entry = idempotencyCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.at > IDEMPOTENCY_TTL) {
    idempotencyCache.delete(cacheKey);
    return null;
  }
  return entry.result;
}

export function storeIdempotency(key, result, scope = "") {
  if (!key) return;
  idempotencyCache.set(scopedKey(key, scope), { result, at: Date.now() });
  if (idempotencyCache.size > 500) {
    const now = Date.now();
    for (const [k, v] of idempotencyCache) {
      if (now - v.at > IDEMPOTENCY_TTL) idempotencyCache.delete(k);
    }
  }
}
