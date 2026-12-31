/**
 * lib/mcp/tools/discord.mjs
 *
 * Discord tools: list channels and post a message/embed immediately.
 * The scheduler's discord_message action already posts embeds on a timer;
 * these tools let staff post now without waiting for a scheduled job.
 */

import { createRequire } from "module";
import { client } from "../../../controllers/discordController.js";
import { buildScheduledEmbed } from "../../discord/scheduledEmbed.mjs";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { compact, requireAny } from "./helpers.mjs";

// Shared site settings object: read values at use time, not at import.
const config = createRequire(import.meta.url)("../../config/config.cjs");

const NODE = ["zander.web.announcements", "zander.web.scheduler"];

/**
 * Convert an ISO 8601 date-time string to a Discord timestamp token.
 * Style: t (short time), T (long time), d (short date), D (long date),
 * f (short date/time, default), F (long date/time), R (relative).
 */
function toDiscordTimestamp(isoString, style = "F") {
  const unix = Math.floor(new Date(isoString).getTime() / 1000);
  if (Number.isNaN(unix)) return isoString;
  return `<t:${unix}:${style}>`;
}

/** The configured guild. Each failure gets its own error so a missing setting never reads as an outage. */
function getGuild() {
  if (!client || !client.isReady?.()) throw new ToolError("The Discord bot is not connected.");
  const guildId = config.discord?.guildId;
  if (!guildId) throw new ToolError("No Discord server is set. Choose one in Dashboard > Settings.");
  const guild = client.guilds.cache.get(guildId);
  if (!guild) throw new ToolError("The Discord bot is connected but is not in the configured Discord server.");
  return guild;
}

export const discordTools = [
  {
    name: "discord_list_channels",
    title: "List Discord channels",
    permission: NODE,
    description:
      "List the server's Discord channels (text and voice) with their ids, names and types. " +
      "Use the id when targeting a channel in discord_post_message or a scheduler discord_message action.",
    inputSchema: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: ["text", "voice", "category", "all"],
          description: "Filter by channel type (default all).",
        },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ type } = {}) {
      const guild = getGuild();

      let channels;
      try {
        channels = await guild.channels.fetch();
      } catch (error) {
        throw new ToolError("Could not fetch Discord channels.");
      }

      const TYPE_MAP = {
        0: "text",
        2: "voice",
        4: "category",
        5: "announcement",
        10: "thread",
        11: "thread",
        12: "thread",
        13: "stage",
        15: "forum",
        16: "media",
      };

      const list = [];
      for (const [, ch] of channels) {
        const chType = TYPE_MAP[ch.type] || `type_${ch.type}`;
        if (type && type !== "all") {
          if (type === "text" && chType !== "text" && chType !== "announcement") continue;
          if (type === "voice" && chType !== "voice" && chType !== "stage") continue;
          if (type === "category" && chType !== "category") continue;
        }
        list.push(compact({
          id: ch.id,
          name: ch.name,
          type: chType,
          parentId: ch.parentId || undefined,
          position: ch.position,
        }));
      }

      list.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      return list;
    },
  },
  {
    name: "discord_post_message",
    title: "Post a Discord message",
    permission: NODE,
    description:
      "Post a message or embed to a Discord text channel immediately. channelId is required (use discord_list_channels " +
      "to find it). Give content for a plain message, or embedTitle and/or embedDescription for an embed. " +
      "This sends a real message visible to everyone in the channel, so confirm the content with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        channelId: { type: "string", description: "Discord channel id." },
        content: {
          type: "string",
          description:
            "Plain text message content. Supports Discord timestamp tokens: use <t:UNIX:style> where UNIX is seconds " +
            "since epoch and style is t (short time), T (long time), d (short date), D (long date), f (short date/time), " +
            "F (long date/time) or R (relative). Each viewer sees the time in their own zone.",
        },
        embedTitle: { type: "string", description: "Embed title." },
        embedDescription: {
          type: "string",
          description:
            "Embed description (plain text or simple HTML, converted to Discord markup). " +
            "Supports Discord timestamp tokens like <t:1735689600:F> for localised times.",
        },
        embedColor: { type: "string", description: "Embed sidebar colour as a hex string, e.g. '#5865F2'." },
        timestamps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              placeholder: { type: "string", description: "Text to replace in content/embedDescription, e.g. '{start}'." },
              dateTime: { type: "string", description: "ISO 8601 date-time to convert." },
              style: { type: "string", enum: ["t", "T", "d", "D", "f", "F", "R"], description: "Discord timestamp style (default F)." },
            },
            required: ["placeholder", "dateTime"],
          },
          description: "Replace placeholders in content/embedDescription with Discord timestamps that render in each viewer's local zone.",
        },
      },
      required: ["channelId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ channelId, content, embedTitle, embedDescription, embedColor, timestamps }, ctx) {
      requireAny(ctx.user, NODE, "post Discord messages");
      if (!client || !client.isReady?.()) {
        throw new ToolError("The Discord bot is not connected.");
      }
      if (!content && !embedTitle && !embedDescription) {
        throw new ToolError("Give content for a plain message, or embedTitle/embedDescription for an embed.");
      }

      if (Array.isArray(timestamps)) {
        for (const ts of timestamps) {
          const token = toDiscordTimestamp(ts.dateTime, ts.style || "F");
          if (content) content = content.replaceAll(ts.placeholder, token);
          if (embedDescription) embedDescription = embedDescription.replaceAll(ts.placeholder, token);
        }
      }

      let channel;
      try {
        channel = await client.channels.fetch(channelId);
      } catch {
        throw new ToolError(`Channel ${channelId} could not be fetched.`);
      }
      if (!channel?.isTextBased?.()) {
        throw new ToolError(`Channel ${channelId} is not a text channel.`);
      }

      const payload = {};
      if (content) payload.content = content;
      if (embedTitle || embedDescription) {
        const embed = buildScheduledEmbed({
          title: embedTitle,
          descriptionHtml: embedDescription,
          color: embedColor,
          footerText: `Posted by ${ctx.user?.username || "Zander"}`,
        });
        payload.embeds = [embed];
      }

      const sent = await channel.send(payload);
      await generateLog(ctx.user.userId, "SUCCESS", "DISCORD", `Posted message in channel ${channelId} (MCP)`).catch(() => {});
      return compact({
        message: "Message posted.",
        messageId: sent?.id,
        channelId,
        channelName: channel.name || undefined,
      });
    },
  },
];
