/**
 * lib/mcp/tools/badges.mjs
 *
 * Profile-badge tools, behind zander.web.badges: list, create, edit and delete
 * badges, see a member's badges, and assign or remove one manually. Cosmetic only.
 */

import db, { luckpermsDb } from "../../../controllers/databaseController.js";
import {
  getAllBadges,
  getBadgeById,
  createBadge,
  updateBadge,
  deleteBadge,
  getBadgesForUser,
  getUsersWithBadge,
  assignBadgeToUser,
  removeBadgeFromUser,
} from "../../../controllers/badgeController.js";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { compact, requireAny } from "./helpers.mjs";

const NODE = ["zander.web.badges"];

const HEX = /^#[0-9a-f]{6}$/i;

const BADGE_FIELDS = {
  name: { type: "string", description: "Shown on the badge (100 characters max)." },
  description: { type: "string", description: "What the badge is for. '' for none." },
  backgroundColor: { type: "string", description: "Hex colour, e.g. #1a1a2e." },
  textColor: { type: "string", description: "Hex colour, e.g. #ffffff." },
  luckpermsGroup: {
    type: "string",
    description:
      "LuckPerms group whose members get this badge automatically and lose it when they leave the group. '' for none: people who already have it then keep it.",
  },
};

function query(sql, params = [], pool = db) {
  return new Promise((resolve, reject) => {
    pool.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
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

async function requireBadge(badgeId) {
  const badge = await getBadgeById(badgeId);
  if (!badge) throw new ToolError(`No badge with id ${badgeId}.`);
  return badge;
}

/** Tidy the given badge fields, refusing bad ones. Fields left out stay out. */
async function checkFields(args) {
  const fields = {};
  for (const name of Object.keys(BADGE_FIELDS)) {
    if (args[name] !== undefined) fields[name] = args[name].trim();
  }

  if (fields.name !== undefined && (!fields.name || fields.name.length > 100)) {
    throw new ToolError("name must be 1 to 100 characters.");
  }
  for (const name of ["backgroundColor", "textColor"]) {
    if (fields[name] !== undefined && !HEX.test(fields[name])) {
      throw new ToolError(`${name} must be a hex colour such as #1a1a2e.`);
    }
  }
  if (fields.luckpermsGroup) {
    // A mistyped group has no members, so the next sync would take the badge
    // from everyone who got it automatically.
    fields.luckpermsGroup = fields.luckpermsGroup.toLowerCase();
    const groups = await query("SELECT name FROM luckperms_groups WHERE name = ?", [fields.luckpermsGroup], luckpermsDb);
    if (!groups.length) throw new ToolError(`No LuckPerms group named "${fields.luckpermsGroup}".`);
  }
  return fields;
}

function badgeView(b) {
  return compact({
    badgeId: b.badgeId,
    name: b.name,
    description: b.description || undefined,
    backgroundColor: b.backgroundColor,
    textColor: b.textColor,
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
    description: "Every badge that can be awarded, with its id, name, colours and linked LuckPerms group.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      requireAny(ctx.user, NODE, "view badges");
      return (await getAllBadges()).map(badgeView);
    },
  },
  {
    name: "badges_create",
    title: "Create a badge",
    permission: NODE,
    description: "Create a new badge. Use badges_assign to give it to people. Confirm with the user first.",
    inputSchema: { type: "object", properties: BADGE_FIELDS, required: ["name"] },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler(args, ctx) {
      requireAny(ctx.user, NODE, "create badges");
      const fields = await checkFields(args);
      const existing = (await getAllBadges()).find((b) => b.name.toLowerCase() === fields.name.toLowerCase());
      if (existing) throw new ToolError(`There is already a "${existing.name}" badge (id ${existing.badgeId}).`);

      const badge = await createBadge({ backgroundColor: "#1a1a2e", textColor: "#ffffff", ...fields });
      await generateLog(ctx.user.userId, "SUCCESS", "BADGE", `Created badge ${badge.badgeId} "${badge.name}" (MCP)`).catch(() => {});
      return { message: `Created the "${badge.name}" badge.`, badge: badgeView(badge) };
    },
  },
  {
    name: "badges_update",
    title: "Edit a badge",
    permission: NODE,
    description:
      "Change a badge for everyone who has it. Fields left out stay as they are. Changing luckpermsGroup changes who gets the badge automatically. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: { badgeId: { type: "integer", minimum: 1 }, ...BADGE_FIELDS },
      required: ["badgeId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    async handler({ badgeId, ...args }, ctx) {
      requireAny(ctx.user, NODE, "edit badges");
      const current = await requireBadge(badgeId);
      const fields = await checkFields(args);
      if (!Object.keys(fields).length) throw new ToolError("Nothing to change: give at least one field.");

      const badge = await updateBadge(badgeId, { ...current, ...fields });
      await generateLog(
        ctx.user.userId, "SUCCESS", "BADGE", `Edited badge ${badgeId} "${badge.name}": ${Object.keys(fields).join(", ")} (MCP)`
      ).catch(() => {});
      return { message: `Updated the "${badge.name}" badge.`, badge: badgeView(badge) };
    },
  },
  {
    name: "badges_delete",
    title: "Delete a badge",
    permission: NODE,
    description:
      "Permanently delete a badge and take it from everyone who has it. This cannot be undone. Confirm the badge's name with the user first. To take it from one person, use badges_remove.",
    inputSchema: {
      type: "object",
      properties: { badgeId: { type: "integer", minimum: 1 } },
      required: ["badgeId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    async handler({ badgeId }, ctx) {
      requireAny(ctx.user, NODE, "delete badges");
      const badge = await requireBadge(badgeId);
      const holders = (await getUsersWithBadge(badgeId)).length;
      await deleteBadge(badgeId);
      const taken = `${holders} ${holders === 1 ? "person" : "people"}`;
      await generateLog(ctx.user.userId, "WARNING", "BADGE", `Deleted badge ${badgeId} "${badge.name}", held by ${taken} (MCP)`).catch(() => {});
      return { message: `Deleted the "${badge.name}" badge and took it from ${taken}.` };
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
      const badge = await requireBadge(badgeId);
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
