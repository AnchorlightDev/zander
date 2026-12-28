/**
 * lib/mcp/tools/announcements.mjs
 *
 * Announcement tools, behind the zander.web.announcements node. An announcement
 * is a "post" that publishes to one or more platforms (web banner, site popup,
 * in-game tip, server-list MOTD, hologram, or Discord via the bot). These call
 * the post service (services/announcementPostService.js) in-process; the acting
 * staff member is recorded as createdBy for the audit log.
 *
 * "discord" is an MCP-only platform: a discord entry in the platforms array
 * posts an embed to the given channelId immediately (or is ignored when
 * disabled), and is not stored in the announcement_posts table. The other
 * platforms continue through the post service as before.
 */

import { BANNER_THEMES, normaliseBannerStyle } from "../../announcementBannerStyle.mjs";
import { client } from "../../../controllers/discordController.js";
import { buildScheduledEmbed } from "../../discord/scheduledEmbed.mjs";
import { ToolError } from "../protocol.mjs";
import { compact, parseDateTime, checkIdempotency, storeIdempotency, idempotencyScope } from "./helpers.mjs";
import { generateLog } from "../../../api/common.js";
import {
  createPost,
  updatePost,
  deletePost,
  getPost,
  listPosts,
} from "../../../services/announcementPostService.js";

const NODE = ["zander.web.announcements"];
const PLATFORMS = ["web", "popup", "tip", "motd", "hologram", "discord"];
const STORED_PLATFORMS = ["web", "popup", "tip", "motd", "hologram"];
const COLOUR_PLATFORMS = new Set(["tip", "motd", "hologram"]);

/** ISO (or "") for a date-ish input; throws ToolError on a bad value. */
function dateField(value, name) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return "";
  try {
    return parseDateTime(value, name).toISOString();
  } catch (e) {
    throw new ToolError(`${name}: ${e?.message || "invalid date"}`);
  }
}

const PLATFORM_FIELDS = {
  platform: { type: "string", enum: PLATFORMS, description: "web = site banner, popup = site popup, tip = in-game tip, motd = server-list MOTD, hologram = in-game hologram frame, discord = post to a Discord channel now." },
  enabled: { type: "boolean", description: "Whether this platform is shown. On update, left out = keep its current state." },
  body: { type: "string", description: "Plain message text (web/popup). Ignored for colour platforms." },
  colourMessageFormat: { type: "string", description: "tip/motd/hologram: message with Minecraft colour codes, e.g. '&6Double XP!'." },
  link: { type: "string", description: "web/popup/tip/hologram: link starting with /, https://, http:// or mailto:." },
  popupButtonText: { type: "string", description: "popup only: button label (60 chars max)." },
  popupImageUrl: { type: "string", description: "popup only: image URL." },
  bannerStyle: {
    type: "object",
    description: "web only: how the site banner looks. Left out on update = keep it.",
    properties: {
      theme: { type: "string", enum: BANNER_THEMES, description: "info (default blue), brand (site colours), success, warning, danger, festive (red and green), dark, or custom." },
      icon: { type: "string", description: "Font Awesome solid icon name, e.g. gift, bullhorn, snowflake; '' for none." },
      title: { type: "string", description: "Bold heading before the message (80 chars)." },
      buttonText: { type: "string", description: "Link button label (40 chars, default 'Learn more')." },
      background: { type: "string", description: "custom theme only: #rrggbb." },
      textColour: { type: "string", description: "custom theme only: #rrggbb, or omit for automatic black/white." },
      dismissible: { type: "boolean", description: "Whether visitors can close it (default true)." },
    },
  },
  hologramGroup: { type: "string", description: "hologram only: group slug (frames in a group rotate)." },
  sortOrder: { type: "integer", description: "hologram only: lower shows first in its group." },
  countdownTo: { type: "string", description: "hologram only: ISO 8601 countdown target, or '' for none." },
  countdownFinishedText: { type: "string", description: "hologram only: text shown once the countdown passes." },
  startDate: { type: "string", description: "Optional: show from this time (ISO 8601 with an offset)." },
  endDate: { type: "string", description: "Optional: stop showing after this time (ISO 8601 with an offset)." },
  channelId: { type: "string", description: "discord only: Discord channel id (use discord_list_channels to find it)." },
  embedTitle: { type: "string", description: "discord only: embed title." },
  embedDescription: { type: "string", description: "discord only: embed description (plain text or simple HTML)." },
  embedColor: { type: "string", description: "discord only: embed sidebar colour, e.g. '#5865F2'." },
};

/**
 * Post a discord platform entry as an embed. Returns the message id, or null
 * if the entry is disabled / the bot is offline.
 */
async function postDiscordEntry(entry, ctx) {
  if (entry.enabled === false) return null;
  if (!client || !client.isReady?.()) throw new ToolError("The Discord bot is not connected.");
  if (!entry.channelId) throw new ToolError("discord platform needs a channelId.");
  const title = entry.embedTitle || entry.body || undefined;
  const descHtml = entry.embedDescription || entry.body || undefined;
  if (!title && !descHtml) throw new ToolError("discord platform needs a body, embedTitle or embedDescription.");

  let channel;
  try {
    channel = await client.channels.fetch(entry.channelId);
  } catch {
    throw new ToolError(`Discord channel ${entry.channelId} could not be fetched.`);
  }
  if (!channel?.isTextBased?.()) {
    throw new ToolError(`Discord channel ${entry.channelId} is not a text channel.`);
  }

  const embed = buildScheduledEmbed({
    title: entry.embedTitle || undefined,
    descriptionHtml: descHtml,
    color: entry.embedColor,
    footerText: `Posted by ${ctx.user?.username || "Zander"}`,
  });
  const sent = await channel.send({ embeds: [embed] });
  return sent?.id || null;
}

/** Map a flat args object (single-platform) or a platforms[] entry to a row. */
function buildPlatform(src) {
  const platform = src.platform || src.announcementType;
  if (!PLATFORMS.includes(platform)) throw new ToolError(`Unknown platform "${platform}".`);
  const row = { platform };
  if (typeof src.enabled === "boolean") row.enabled = src.enabled;
  for (const key of ["body", "colourMessageFormat", "link", "popupButtonText", "popupImageUrl", "hologramGroup", "countdownFinishedText"]) {
    if (src[key] !== undefined) row[key] = src[key];
  }
  if (src.sortOrder !== undefined) row.sortOrder = src.sortOrder;
  if (src.bannerStyle !== undefined) row.bannerStyle = src.bannerStyle;
  if (src.countdownTo !== undefined) row.countdownTo = dateField(src.countdownTo, "countdownTo");
  if (src.startDate !== undefined) row.startDate = dateField(src.startDate, "startDate");
  if (src.endDate !== undefined) row.endDate = dateField(src.endDate, "endDate");
  return row;
}

/**
 * For announcements_update: fill fields the caller left out from the platform's
 * existing row, so an omitted `enabled` or end date does not silently re-enable a
 * draft/expired post or clear its schedule. "" still clears a field.
 */
export function mergeWithExisting(row, existing) {
  if (!existing) return row;
  const merged = { ...row };
  const keep = (key, value) => {
    if (merged[key] === undefined && value !== undefined && value !== null) merged[key] = value;
  };
  keep("enabled", Boolean(existing.enabled));
  // body and colourMessageFormat are alternatives for the same text, so new
  // text in either one replaces the old message rather than merging with it.
  if (row.body === undefined && row.colourMessageFormat === undefined) {
    keep("body", existing.body);
    keep("colourMessageFormat", existing.colourMessageFormat);
  }
  for (const key of ["link", "popupButtonText", "popupImageUrl", "hologramGroup", "countdownFinishedText", "sortOrder"]) {
    keep(key, existing[key]);
  }
  keep("bannerStyle", existing.bannerStyle);
  for (const key of ["countdownTo", "startDate", "endDate"]) {
    keep(key, existing[key] ? new Date(existing[key]).toISOString() : undefined);
  }
  return merged;
}

function platformView(r) {
  return compact({
    announcementId: r.announcementId,
    platform: r.announcementType,
    enabled: Boolean(r.enabled),
    body: r.body || undefined,
    colourMessageFormat: r.colourMessageFormat || undefined,
    link: r.link || undefined,
    popupButtonText: r.popupButtonText || undefined,
    popupImageUrl: r.popupImageUrl || undefined,
    bannerStyle: r.announcementType === "web" ? normaliseBannerStyle(r.bannerStyle) || undefined : undefined,
    hologramGroup: r.hologramGroup || undefined,
    sortOrder: r.announcementType === "hologram" ? r.sortOrder : undefined,
    countdownTo: r.countdownTo ? new Date(r.countdownTo).toISOString() : undefined,
    countdownFinishedText: r.countdownFinishedText || undefined,
    startDate: r.startDate ? new Date(r.startDate).toISOString() : undefined,
    endDate: r.endDate ? new Date(r.endDate).toISOString() : undefined,
  });
}

function postView(post) {
  return compact({
    postId: post.postId,
    title: post.title || undefined,
    status: post.status,
    createdAt: post.createdAt ? new Date(post.createdAt).toISOString() : undefined,
    platforms: (post.platforms || []).map(platformView),
  });
}

function asValidationError(error) {
  if (error?.errors) return new ToolError(error.errors.join(" "));
  return error;
}

export const announcementTools = [
  {
    name: "announcements_list",
    title: "List announcements",
    feature: "announcements",
    permission: NODE,
    description: "List announcement posts and their platform rows. Optional filters: platform, status (active/scheduled/ended/disabled), hologram group.",
    inputSchema: {
      type: "object",
      properties: {
        platform: { type: "string", enum: STORED_PLATFORMS },
        status: { type: "string", enum: ["active", "scheduled", "ended", "disabled"] },
        group: { type: "string", description: "Hologram group slug (use with platform=hologram)." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ platform, status, group }, ctx) {
      const posts = await listPosts({ platform, status, group });
      return posts.map(postView);
    },
  },
  {
    name: "announcements_create",
    title: "Create announcement",
    feature: "announcements",
    permission: NODE,
    description:
      "Create an announcement post that publishes to one or more platforms. Pass `platforms` (an array, each with a `platform` and its fields) " +
      "to publish to several at once, or a single `announcementType` plus its fields for a one-platform post. It goes live straight away unless " +
      "disabled or given a future startDate, so confirm the wording first.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Optional post title; defaults to the start of the message." },
        enabled: { type: "boolean", description: "Whether the post is shown (default true). false = save as a draft." },
        platforms: {
          type: "array",
          description: "One entry per platform to publish to.",
          items: { type: "object", properties: PLATFORM_FIELDS, required: ["platform"] },
        },
        // Single-platform backward-compatible fields:
        announcementType: { type: "string", enum: PLATFORMS, description: "Single-platform shortcut: the one platform to publish to." },
        body: PLATFORM_FIELDS.body,
        colourMessageFormat: PLATFORM_FIELDS.colourMessageFormat,
        link: PLATFORM_FIELDS.link,
        popupButtonText: PLATFORM_FIELDS.popupButtonText,
        popupImageUrl: PLATFORM_FIELDS.popupImageUrl,
        bannerStyle: PLATFORM_FIELDS.bannerStyle,
        hologramGroup: PLATFORM_FIELDS.hologramGroup,
        sortOrder: PLATFORM_FIELDS.sortOrder,
        countdownTo: PLATFORM_FIELDS.countdownTo,
        countdownFinishedText: PLATFORM_FIELDS.countdownFinishedText,
        startDate: PLATFORM_FIELDS.startDate,
        endDate: PLATFORM_FIELDS.endDate,
        idempotencyKey: {
          type: "string",
          description: "Optional client key: if the same key is sent again within 10 minutes, the original result is returned.",
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler(args, ctx) {
      const idempotency = idempotencyScope(ctx, "announcements_create");
      const prior = checkIdempotency(args.idempotencyKey, idempotency);
      if (prior) return prior;
      let allPlatforms;
      if (Array.isArray(args.platforms) && args.platforms.length) {
        allPlatforms = args.platforms.map(buildPlatform);
      } else if (args.announcementType) {
        allPlatforms = [buildPlatform(args)];
      } else {
        throw new ToolError("Provide either `platforms` or a single `announcementType`.");
      }

      const discordEntries = allPlatforms.filter((p) => p.platform === "discord");
      const storedPlatforms = allPlatforms.filter((p) => p.platform !== "discord");

      const shared = { enabled: args.enabled !== false };
      if (args.startDate !== undefined) shared.startDate = dateField(args.startDate, "startDate");
      if (args.endDate !== undefined) shared.endDate = dateField(args.endDate, "endDate");

      let post = null;
      if (storedPlatforms.length) {
        try {
          const postId = await createPost({
            title: args.title || null,
            shared,
            platforms: storedPlatforms,
            createdBy: ctx.user.userId,
          });
          await generateLog(ctx.user.userId, "SUCCESS", "ANNOUNCEMENT", `Created post ${postId} (MCP)`).catch(() => {});
          post = await getPost(postId);
        } catch (error) {
          throw asValidationError(error);
        }
      }

      const discordResults = [];
      for (const entry of discordEntries) {
        const messageId = await postDiscordEntry(entry, ctx);
        if (messageId) discordResults.push({ channelId: entry.channelId, messageId });
      }

      const result = compact({
        message: "Announcement created.",
        post: post ? postView(post) : undefined,
        discord: discordResults.length ? discordResults : undefined,
      });
      storeIdempotency(args.idempotencyKey, result, idempotency);
      return result;
    },
  },
  {
    name: "announcements_update",
    title: "Update announcement",
    feature: "announcements",
    permission: NODE,
    description:
      "Replace an announcement post's platforms. Pass the full desired `platforms` set (platforms left out are removed). " +
      "Fields left out of a platform that already exists keep their current values (pass \"\" to clear one), including its enabled state and dates. " +
      "To just hide a post, set enabled=false (whole post) or enabled=false on every platform.",
    inputSchema: {
      type: "object",
      properties: {
        postId: { type: "integer", minimum: 1 },
        title: { type: "string" },
        enabled: { type: "boolean", description: "Apply to the whole post (draft toggle). Left out = each platform keeps its current state." },
        platforms: {
          type: "array",
          items: { type: "object", properties: PLATFORM_FIELDS, required: ["platform"] },
        },
      },
      required: ["postId", "platforms"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler(args, ctx) {
      const existing = await getPost(args.postId);
      if (!existing) throw new ToolError(`Post ${args.postId} not found.`);
      const incoming = (args.platforms || []).map(buildPlatform);
      if (incoming.some((p) => p.platform === "discord")) {
        throw new ToolError("discord is a send-once platform; use discord_post_message instead. Remove it from the platforms array.");
      }
      const existingByType = new Map((existing.platforms || []).map((r) => [r.announcementType, r]));
      const platforms = incoming.map((row) => {
        if (typeof args.enabled === "boolean" && row.enabled === undefined) row.enabled = args.enabled;
        return mergeWithExisting(row, existingByType.get(row.platform));
      });
      try {
        await updatePost(args.postId, {
          title: args.title !== undefined ? args.title : existing.title,
          shared: typeof args.enabled === "boolean" ? { enabled: args.enabled } : {},
          platforms,
          updatedBy: ctx.user.userId,
        });
        await generateLog(ctx.user.userId, "SUCCESS", "ANNOUNCEMENT", `Edited post ${args.postId} (MCP)`).catch(() => {});
        const post = await getPost(args.postId);
        return { message: "Announcement updated.", post: postView(post) };
      } catch (error) {
        throw asValidationError(error);
      }
    },
  },
  {
    name: "announcements_delete",
    title: "Delete announcement",
    feature: "announcements",
    permission: NODE,
    description: "Permanently delete an announcement post and all its platform rows. To hide it instead, update it with every platform disabled.",
    inputSchema: {
      type: "object",
      properties: { postId: { type: "integer", minimum: 1 } },
      required: ["postId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    async handler({ postId }, ctx) {
      const existing = await getPost(postId);
      if (!existing) throw new ToolError(`Post ${postId} not found.`);
      await deletePost(postId);
      await generateLog(ctx.user.userId, "WARNING", "ANNOUNCEMENT", `Deleted post ${postId} (MCP)`).catch(() => {});
      return { message: "Announcement deleted." };
    },
  },
];
