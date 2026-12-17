/**
 * lib/forums/forumLog.mjs
 *
 * The forum log: a Discord embed per forum change, sent to the
 * discord.webhooks.forumLog webhook (Site settings). The website routes, the
 * MCP forum tools, the scheduler's forum actions and the scheduled-publish
 * cron all log through here, so a change shows up the same way whoever made it.
 */
import { createRequire } from "module";
import { MessageBuilder, Webhook } from "discord-webhook-node";
import { sendWebhookMessage } from "../discord/webhooks.mjs";

const require = createRequire(import.meta.url);
const sharedConfig = require("../config/config.cjs");

export const FORUM_LOG_COLORS = {
  create: 0x22c55e,   // green
  reply: 0x3b82f6,    // blue
  edit: 0xf59e0b,     // amber
  delete: 0xef4444,   // red
  lock: 0xf97316,     // orange
  unlock: 0x22c55e,   // green
  sticky: 0xa855f7,   // purple
  unsticky: 0x6b7280, // gray
  archive: 0x64748b,  // slate
  unarchive: 0x22c55e,// green
  move: 0x0ea5e9,     // sky
  report: 0xdc2626,   // red
};

export const FLAG_ACTION_LABELS = {
  lock: "Discussion Locked",
  unlock: "Discussion Unlocked",
  sticky: "Discussion Pinned",
  unsticky: "Discussion Unpinned",
  archive: "Discussion Archived",
  unarchive: "Discussion Unarchived",
};

export function stripHtmlAndTruncate(html, maxLength = 200) {
  if (!html) return "";
  // Limit input length before applying regex to prevent ReDoS
  const capped = String(html).slice(0, 50_000);
  const text = capped
    .replace(/<[^>]{0,2000}>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength) + "…";
}

/** Send one embed. `config` is the site config (defaults to the shared one). */
export function sendForumLog(config, { action, title, description, url, avatarUrl, fields }) {
  const webhookUrl = (config || sharedConfig).discord?.webhooks?.forumLog;
  if (!webhookUrl) return;

  try {
    const hook = new Webhook(webhookUrl);
    const embed = new MessageBuilder()
      .setTitle(title)
      .setColor(FORUM_LOG_COLORS[action] || 0x6b7280)
      .setTimestamp();

    if (description) embed.setDescription(description);
    if (url) embed.setURL(url);
    if (avatarUrl) embed.setThumbnail(avatarUrl);
    if (fields) {
      fields.forEach(([name, value, inline]) => {
        if (value) embed.addField(name, value, inline ?? true);
      });
    }

    sendWebhookMessage(hook, embed, { context: `forums#${action}` });
  } catch (err) {
    console.error("Failed to send forum log webhook", err);
  }
}

/** The public link to a discussion (or one post in it), from siteAddress. */
export function discussionLink(discussion, postId) {
  const base = (process.env.siteAddress || "").trim().replace(/\/+$/, "");
  if (!base || !discussion?.discussionId) return undefined;
  const slug = discussion.slug ? `/${discussion.slug}` : "";
  return `${base}/forums/discussion/${discussion.discussionId}${slug}${postId ? `#post-${postId}` : ""}`;
}

/** The actor field value for a change made outside the website. */
export function viaLabel(username, via) {
  return `${username || "Unknown"} (${via})`;
}

/**
 * Log a change made outside a web request (MCP, scheduler, cron).
 *   action, title   as for sendForumLog
 *   discussion      { discussionId, slug, title }
 *   actor           text for the actor field, e.g. "Ben (via MCP)"
 *   actorField      its label (default "Action By")
 *   category        category name, if worth showing
 *   content         post HTML, shown as a short snippet
 *   description     overrides the default "**title**"
 *   postId          link to that post instead of the discussion
 *   uuid            Minecraft UUID for the thumbnail
 */
export function logForumEvent({ action, title, discussion, actor, actorField = "Action By", category, content, description, postId, uuid }) {
  const fields = [[actorField, actor || "Unknown"]];
  if (category) fields.push(["Category", category]);
  if (content !== undefined) fields.push(["Content", stripHtmlAndTruncate(content) || "—", false]);
  sendForumLog(null, {
    action,
    title,
    description: description || `**${discussion?.title || `Discussion #${discussion?.discussionId}`}**`,
    url: action === "delete" ? undefined : discussionLink(discussion, postId),
    avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
    fields,
  });
}

/**
 * Log a draft or scheduled discussion going live (scheduler action, cron), with
 * its author shown as on the website. Never throws: logging must not fail a run.
 */
export async function logPublished(discussionId, publishedBy) {
  try {
    const { getDiscussionWithCategory } = await import("../../controllers/forumController.js");
    const found = await getDiscussionWithCategory(discussionId);
    if (!found?.discussion) return;
    const d = found.discussion;
    const { prisma } = await import("../../controllers/databaseController.js");
    const author = d.createdBy
      ? await prisma.users.findUnique({ where: { userId: Number(d.createdBy) }, select: { username: true, uuid: true } }).catch(() => null)
      : null;
    logForumEvent({
      action: "create",
      title: "New Discussion Created",
      discussion: d,
      actor: viaLabel(author?.username, `published by ${publishedBy}`),
      actorField: "Author",
      category: found.category?.name,
      uuid: author?.uuid,
    });
  } catch (err) {
    console.error("[forumLog] Failed to log a published discussion", err?.message || err);
  }
}

/** Turn a { isLocked, isSticky, isArchived } change into the website's action names. */
export function flagActions(flags = {}) {
  const out = [];
  if (typeof flags.isLocked === "boolean") out.push(flags.isLocked ? "lock" : "unlock");
  if (typeof flags.isSticky === "boolean") out.push(flags.isSticky ? "sticky" : "unsticky");
  if (typeof flags.isArchived === "boolean") out.push(flags.isArchived ? "archive" : "unarchive");
  return out;
}

/** One log entry per flag changed, as the website does. */
export function logFlagChanges({ discussion, flags, actor }) {
  for (const action of flagActions(flags)) {
    logForumEvent({ action, title: FLAG_ACTION_LABELS[action], discussion, actor });
  }
}
