/**
 * lib/mcp/tools/auditLogs.mjs
 *
 * Read-only access to the audit log (the `logs` table behind Dashboard >
 * Logs), behind zander.web.logs. Answers "who changed X, and when".
 */

import db from "../../../controllers/databaseController.js";
import { ToolError } from "../protocol.mjs";
import { compact, parseDateTime, requireAny } from "./helpers.mjs";

const NODE = ["zander.web.logs"];
export const MAX_LOGS = 100;

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

/** LIKE pattern for a plain substring: %, _ and \ in the input match literally. */
export function likeContains(text) {
  return `%${String(text).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * The WHERE clause and parameters for a search. Pure, so it is testable
 * without a database.
 */
export function buildLogQuery({ user, feature, type, contains, since, until, limit } = {}) {
  const where = [];
  const params = [];

  if (user !== undefined && String(user).trim() !== "") {
    const value = String(user).trim();
    where.push("(LOWER(u.username) = LOWER(?) OR l.creatorId = ?)");
    params.push(value, /^\d+$/.test(value) ? Number(value) : -1);
  }
  if (feature) {
    where.push("UPPER(l.logFeature) = UPPER(?)");
    params.push(String(feature).trim());
  }
  if (type) {
    where.push("UPPER(l.logType) = UPPER(?)");
    params.push(String(type).trim());
  }
  if (contains) {
    where.push("l.description LIKE ?");
    params.push(likeContains(contains));
  }
  if (since) {
    where.push("l.actionedDateTime >= ?");
    params.push(parseDateTime(since, "since"));
  }
  if (until) {
    where.push("l.actionedDateTime <= ?");
    params.push(parseDateTime(until, "until"));
  }

  const take = Math.min(Math.max(Number(limit) || 25, 1), MAX_LOGS);
  const sql =
    "SELECT l.logId, l.creatorId, u.username, l.logFeature, l.logType, l.description, l.actionedDateTime " +
    "FROM logs l LEFT JOIN users u ON l.creatorId = u.userId " +
    (where.length ? `WHERE ${where.join(" AND ")} ` : "") +
    "ORDER BY l.actionedDateTime DESC, l.logId DESC LIMIT ?";
  params.push(take);
  return { sql, params };
}

export const auditLogTools = [
  {
    name: "logs_search",
    title: "Search the audit log",
    permission: NODE,
    description:
      "Search the staff audit log (Dashboard > Logs), newest first. Filter by who did it (username or user id), " +
      "feature (e.g. FORUM, FORMS, RANK, PUNISHMENT; see logs_list_features), type (e.g. SUCCESS, ERROR), " +
      "text in the description, and a date range. Every filter is optional.",
    inputSchema: {
      type: "object",
      properties: {
        user: { type: "string", description: "Username or user id of whoever performed the action." },
        feature: { type: "string", description: "Feature area, as listed by logs_list_features." },
        type: { type: "string", description: "Log type, e.g. SUCCESS or ERROR." },
        contains: { type: "string", description: "Text the description must contain." },
        since: { type: "string", description: "ISO 8601 date-time; only entries at or after it." },
        until: { type: "string", description: "ISO 8601 date-time; only entries at or before it." },
        limit: { type: "integer", minimum: 1, maximum: MAX_LOGS, description: `Default 25, max ${MAX_LOGS}.` },
      },
    },
    annotations: { readOnlyHint: true },
    async handler(args, ctx) {
      requireAny(ctx.user, NODE, "read the audit log");
      const { sql, params } = buildLogQuery(args || {});
      const rows = await query(sql, params);
      return rows.map((r) => compact({
        logId: r.logId,
        when: r.actionedDateTime,
        by: r.username || (r.creatorId ? `User #${r.creatorId}` : undefined),
        feature: r.logFeature || undefined,
        type: r.logType || undefined,
        description: r.description || undefined,
      }));
    },
  },
  {
    name: "logs_list_features",
    title: "Audit log feature areas",
    permission: NODE,
    description: "The feature areas that appear in the audit log, with how many entries each has. Use these with logs_search.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      requireAny(ctx.user, NODE, "read the audit log");
      const rows = await query(
        "SELECT logFeature, COUNT(*) AS entries, MAX(actionedDateTime) AS latest FROM logs " +
          "WHERE logFeature IS NOT NULL AND logFeature <> '' GROUP BY logFeature ORDER BY logFeature"
      );
      if (!rows.length) throw new ToolError("The audit log is empty.");
      return rows.map((r) => ({ feature: r.logFeature, entries: Number(r.entries), latest: r.latest }));
    },
  },
];
