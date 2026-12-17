/**
 * lib/mcp/tools/badges.mjs
 *
 * Profile-badge tools, behind zander.web.badges: list badges, see a member's
 * badges, and assign or remove one manually. Cosmetic only.
 */

import db from "../../../controllers/databaseController.js";
import {
  getAllBadges,
  getBadgeById,
  getBadgesForUser,
  assignBadgeToUser,
  removeBadgeFromUser,
} from "../../../controllers/badgeController.js";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { compact, requireAny } from "./helpers.mjs";

const NODE = ["zander.web.badges"];

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

async function resolveUserId(username) {
  const rows = await query(
    // username is not unique: a placeholder row can share a real player's name.
    "SELECT userId FROM users WHERE LOWER(username) = LOWER(?) ORDER BY COALESCE(is_placeholder, 0) ASC, userId ASC LIMIT 1",
    [username]
  );
  if (!rows.length) throw new ToolError(`No member named "${username}".`);
  return rows[0].userId;
}

function badgeView(b) {
  return compact({
    badgeId: b.badgeId,
    name: b.name,
    description: b.description || undefined,
    luckpermsGroup: b.luckpermsGroup || undefined,
    earnedAt: b.earnedAt || undefined,
    manual: b.isManual === undefined ? undefined : Boolean(b.isManual),
  });
}

export const badgeTools = [
  {
    name: "badges_list",
    title: "List badges",
    permission: NODE,
    description: "Every badge that can be awarded, with its id and name.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      requireAny(ctx.user, NODE, "view badges");
      return (await getAllBadges()).map(badgeView);
    },
  },
  {
    name: "badges_for_user",
    title: "A member's badges",
    permission: NODE,
    description: "The badges a member currently holds, by username.",
    inputSchema: {
      type: "object",
      properties: { username: { type: "string", description: "Site/Minecraft username." } },
      required: ["username"],
    },
    annotations: { readOnlyHint: true },
    async handler({ username }, ctx) {
      requireAny(ctx.user, NODE, "view badges");
      const userId = await resolveUserId(username);
      return (await getBadgesForUser(userId)).map(badgeView);
    },
  },
  {
    name: "badges_assign",
    title: "Give a member a badge",
    permission: NODE,
    description: "Manually give a member a badge, by username and badge id. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        username: { type: "string", description: "Site/Minecraft username." },
        badgeId: { type: "integer", minimum: 1 },
      },
      required: ["username", "badgeId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ username, badgeId }, ctx) {
      requireAny(ctx.user, NODE, "assign badges");
      const badge = await getBadgeById(badgeId);
      if (!badge) throw new ToolError(`No badge with id ${badgeId}.`);
      const userId = await resolveUserId(username);
      await assignBadgeToUser(userId, badgeId);
      await generateLog(ctx.user.userId, "SUCCESS", "BADGE", `Assigned badge ${badgeId} to ${username} (MCP)`).catch(() => {});
      return { message: `Gave ${username} the "${badge.name}" badge.` };
    },
  },
  {
    name: "badges_remove",
    title: "Remove a member's badge",
    permission: NODE,
    description: "Remove a badge from a member, by username and badge id. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        username: { type: "string", description: "Site/Minecraft username." },
        badgeId: { type: "integer", minimum: 1 },
      },
      required: ["username", "badgeId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    async handler({ username, badgeId }, ctx) {
      requireAny(ctx.user, NODE, "remove badges");
      const userId = await resolveUserId(username);
      await removeBadgeFromUser(userId, badgeId);
      await generateLog(ctx.user.userId, "WARNING", "BADGE", `Removed badge ${badgeId} from ${username} (MCP)`).catch(() => {});
      return { message: `Removed badge ${badgeId} from ${username}.` };
    },
  },
];
