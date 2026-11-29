/**
 * lib/mcp/tools/punishments.mjs
 *
 * Web-punishment write tools, behind zander.web.punishment.manage. They mirror
 * the dashboard flow (routes/dashboard/webPunishments.js): issue a web warning
 * or ban, and lift one. In-game (LiteBans) bans are issued through the Discord
 * /punish command, not here, and are deliberately out of scope.
 */

import { client as discordClient } from "../../../controllers/discordController.js";
import {
  createPunishment,
  liftPunishment,
  getPunishmentById,
} from "../../../controllers/discordPunishmentController.js";
import { getUserByUsername } from "../../../services/profileService.js";
import { getUserPermissions } from "../../../controllers/userController.js";
import { sendPunishmentWebhook } from "../../../commands/punish.mjs";
import { hasPermission } from "../../../lib/discord/permissions.mjs";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { requireAny } from "./helpers.mjs";

const MANAGE = ["zander.web.punishment.manage"];
const TYPES = ["WARN", "TEMP_BAN", "PERM_BAN"];
const TYPE_LABEL = { WARN: "Warning", TEMP_BAN: "Temporary Ban", PERM_BAN: "Permanent Ban" };

/** "30m" / "1h" / "7d" / "2w" -> milliseconds, or null. */
function parseDuration(input) {
  const match = String(input || "").trim().match(/^(\d+)\s*(m|h|d|w)$/i);
  if (!match) return null;
  const units = { m: 60000, h: 3600000, d: 86400000, w: 604800000 };
  return parseInt(match[1], 10) * units[match[2].toLowerCase()];
}

export const punishmentTools = [
  {
    name: "punishments_web_issue",
    title: "Issue a web punishment",
    permission: MANAGE,
    description:
      "Issue a web warning or ban to a member: WARN, TEMP_BAN (needs a duration like 7d) or PERM_BAN. Affects the member's " +
      "site access and notifies them, so show the user the exact details and confirm first. You cannot punish yourself or " +
      "anyone holding permissions you lack.",
    inputSchema: {
      type: "object",
      properties: {
        username: { type: "string", description: "Site/Minecraft username of the member to punish." },
        type: { type: "string", enum: TYPES },
        reason: { type: "string" },
        duration: { type: "string", description: "Required for TEMP_BAN, e.g. 30m, 1h, 7d, 2w." },
      },
      required: ["username", "type", "reason"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async handler({ username, type, reason, duration }, ctx) {
      requireAny(ctx.user, MANAGE, "issue web punishments");
      if (!TYPES.includes(type)) throw new ToolError(`type must be one of ${TYPES.join(", ")}.`);
      if (!String(reason || "").trim()) throw new ToolError("A reason is required.");

      const target = await getUserByUsername(username);
      if (!target) throw new ToolError(`No member named "${username}".`);
      if (Number(target.userId) === Number(ctx.user.userId)) throw new ToolError("You cannot punish yourself.");

      // Same outrank rule as the dashboard: the actor must hold every permission
      // the target holds, so you cannot punish an equal or higher rank.
      try {
        const targetPermissions = await getUserPermissions(target);
        const actorPermissions = Array.isArray(ctx.user.permissions) ? ctx.user.permissions : [];
        const outranked = !(targetPermissions || []).every((node) => hasPermission(actorPermissions, node));
        if (outranked) throw new ToolError(`You cannot punish ${target.username}: they hold permissions you do not.`);
      } catch (error) {
        if (error instanceof ToolError) throw error;
        // If permissions can't be loaded, fail closed rather than punish blindly.
        throw new ToolError("Couldn't verify you outrank that member, so the punishment was not issued.");
      }

      let expiresAt = null;
      let durationMs = null;
      if (type === "TEMP_BAN") {
        durationMs = parseDuration(duration);
        if (!durationMs) throw new ToolError("TEMP_BAN needs a valid duration, e.g. 30m, 1h, 7d, 2w.");
        expiresAt = new Date(Date.now() + durationMs);
      }

      await createPunishment({
        type,
        platform: "WEB",
        targetPlayerId: target.userId,
        actorPlayerId: ctx.user.userId,
        actorNameSnapshot: ctx.user.username,
        reason: String(reason).trim(),
        expiresAt,
      });

      await sendPunishmentWebhook({
        type,
        targetTag: target.username,
        actorTag: ctx.user.username,
        reason: String(reason).trim(),
        durationMs,
        platform: "Web",
        punishmentLink: `${process.env.siteAddress || ""}/dashboard/web-punishments`,
      }).catch(() => {});

      if (target.discordId && discordClient) {
        try {
          const discordUser = await discordClient.users.fetch(target.discordId);
          if (discordUser) {
            const lines = [`You have received a Web ${TYPE_LABEL[type]}.`, `Reason: ${String(reason).trim()}`];
            if (type === "TEMP_BAN" && expiresAt) lines.push(`Expires: ${expiresAt.toISOString()}`);
            if (type === "PERM_BAN") lines.push("Duration: Permanent");
            await discordUser.send(lines.join("\n"));
          }
        } catch {
          // DM is best-effort, exactly as the dashboard treats it.
        }
      }

      await generateLog(ctx.user.userId, "WARNING", "PUNISHMENT", `Web ${type} issued to ${target.username} (MCP)`).catch(() => {});
      return { message: `${TYPE_LABEL[type]} issued to ${target.username}.`, expiresAt: expiresAt ? expiresAt.toISOString() : undefined };
    },
  },
  {
    name: "punishments_web_lift",
    title: "Lift a web punishment",
    permission: MANAGE,
    description: "Lift an active web punishment by its id (from punishments_list_web). Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer", minimum: 1 } },
      required: ["id"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ id }, ctx) {
      requireAny(ctx.user, MANAGE, "lift web punishments");
      const punishment = await getPunishmentById(id);
      if (!punishment || punishment.platform !== "WEB") throw new ToolError(`No web punishment with id ${id}.`);
      if (punishment.status !== "ACTIVE") throw new ToolError("That punishment is not currently active.");
      await liftPunishment(id);
      await generateLog(ctx.user.userId, "SUCCESS", "PUNISHMENT", `Lifted web punishment ${id} (MCP)`).catch(() => {});
      return { message: "Punishment lifted." };
    },
  },
];
