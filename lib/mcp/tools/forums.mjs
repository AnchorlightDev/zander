/**
 * lib/mcp/tools/forums.mjs
 *
 * Forum tools, behind the zander.web.forums node. They read categories and
 * discussions and let a staff member start a thread, reply, move, lock/pin/
 * archive or delete one. They call controllers/forumController.js in-process;
 * the acting staff member is recorded as the author and in the audit log.
 */

import {
  getAllCategoriesForAdmin,
  getCategoryById,
  getCategoryBySlug,
  getRecentDiscussions,
  getDiscussionWithCategory,
  getDiscussionPosts,
  createDiscussion,
  createReply,
  getPostById,
  updateDiscussion,
  updatePost,
  moveDiscussion,
  setDiscussionFlags,
  deleteDiscussion,
  publishDiscussion,
} from "../../../controllers/forumController.js";
import { generateLog } from "../../../api/common.js";
import { FLAG_ACTION_LABELS, flagActions, logForumEvent, viaLabel } from "../../forums/forumLog.mjs";
import { hasActiveWebBan } from "../../../controllers/discordPunishmentController.js";
import { ToolError } from "../protocol.mjs";
import { compact, holdsAny, parseDateTime, requireAny, siteUrl, checkIdempotency, storeIdempotency, idempotencyScope } from "./helpers.mjs";
import { getPollByDiscussionId } from "../../../controllers/forumPollController.js";
import { getTimePollByDiscussionId } from "../../../controllers/forumTimePollController.js";

const NODE = ["zander.web.forums"];

/** Who made an MCP change, for the forum log. */
const mcpActor = (ctx) => viaLabel(ctx.user?.username, "via MCP");

// The website's forum moderation nodes (routes/forumRoutes.js PERMISSIONS).
// zander.web.forums only opens the category dashboard; moderating a thread
// needs the same nodes the website checks.
const MODERATE = "zander.forums.moderate";
const LOCK = "zander.forums.discussion.lock";
const STICKY = "zander.forums.discussion.sticky";
const ARCHIVE = "zander.forums.discussion.archive";

// The website's access rules (routes/forumRoutes.js), applied here too so a
// tool never shows or changes what its caller could not on the site.

/** Does the caller hold the category's view node? Every MCP caller is signed in. */
function canViewCategory(category, ctx) {
  const node = category?.viewPermission;
  if (!node || node === "@authenticated") return true;
  return holdsAny(ctx?.user, [node]);
}

/** Can the caller start a discussion in the category? Moderators always can. */
function canPostInCategory(category, ctx) {
  const node = category?.postPermission;
  if (!node || node === "@authenticated") return true;
  return holdsAny(ctx?.user, [node, MODERATE]);
}

/**
 * Can the caller open this discussion? They need the category's view node,
 * and a draft or scheduled thread is only open to its author and moderators.
 */
function canOpenDiscussion(found, ctx) {
  if (!canViewCategory(found.category, ctx)) return false;
  const status = found.discussion.status;
  if (!status || status === "published") return true;
  const isAuthor = ctx?.user?.userId != null && Number(found.discussion.createdBy) === Number(ctx.user.userId);
  return isAuthor || holdsAny(ctx?.user, [MODERATE]);
}

/** Load a discussion the caller can open, or answer exactly as if it did not exist. */
async function findOpenDiscussion(discussionId, ctx) {
  const found = await getDiscussionWithCategory(discussionId);
  if (!found || !canOpenDiscussion(found, ctx)) throw new ToolError(`Discussion #${discussionId} not found.`);
  return found;
}

/** Flatten the admin category tree into a plain list, parents before children. */
function flattenCategories(tree, out = []) {
  for (const node of tree || []) {
    out.push(node);
    if (node.children?.length) flattenCategories(node.children, out);
  }
  return out;
}

/** Every category as a flat list. getAllCategoriesForAdmin returns { tree, flat }. */
async function listAllCategories() {
  const result = await getAllCategoriesForAdmin();
  return flattenCategories(result?.tree);
}

/** Resolve a category argument (numeric id, slug, or name) to its row. */
async function resolveCategory(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number" || /^\d+$/.test(String(value))) {
    return getCategoryById(Number(value));
  }
  const bySlug = await getCategoryBySlug(String(value).toLowerCase());
  if (bySlug) return bySlug;
  const all = await listAllCategories();
  return all.find((c) => String(c.name).toLowerCase() === String(value).toLowerCase()) || null;
}

/** Strip tags so a post reads as plain text in a tool result. */
function toText(html) {
  return String(html || "")
    .replace(/<br\s*\/?>(?=.)/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Turn plain text (blank-line paragraphs) into the simple HTML forums store. */
function textToHtml(text) {
  const value = String(text || "").trim();
  if (!value) return "";
  if (/<[a-z][\s\S]*>/i.test(value)) return value; // already HTML
  return value
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function discussionUrl(d) {
  return siteUrl(`/forums/discussion/${d.discussionId}/${d.slug || ""}`.replace(/\/$/, ""));
}

function discussionView(d, categoryName) {
  return compact({
    discussionId: d.discussionId,
    title: d.title,
    category: categoryName || d.categoryName || undefined,
    categoryId: d.categoryId,
    status: d.status || undefined,
    locked: d.isLocked ? true : undefined,
    pinned: d.isSticky ? true : undefined,
    archived: d.isArchived ? true : undefined,
    replyCount: d.replyCount !== undefined ? Number(d.replyCount) : undefined,
    views: d.viewCount !== undefined ? Number(d.viewCount) : undefined,
    createdAt: d.createdAt,
    lastPostAt: d.lastPostAt || undefined,
    url: discussionUrl(d),
  });
}

export const forumTools = [
  {
    name: "forums_list_categories",
    title: "List forum categories",
    feature: "forums",
    permission: NODE,
    description: "Every forum category, with its id, slug and parent, for use when posting or moving a discussion.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler() {
      const categories = await listAllCategories();
      return categories.map((c) =>
        compact({
          categoryId: c.categoryId,
          name: c.name,
          slug: c.slug,
          parentCategoryId: c.parentCategoryId || undefined,
          description: c.description || undefined,
        })
      );
    },
  },
  {
    name: "forums_list_discussions",
    title: "List forum discussions",
    feature: "forums",
    permission: NODE,
    description:
      "Discussions, newest activity first. Filter by category (id, slug or name) and/or search text in the title. " +
      "Omit category to search across every category.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "Category id, slug or name. Omit for all categories." },
        search: { type: "string", description: "Match text in the discussion title." },
        includeArchived: { type: "boolean", description: "Include archived discussions (default false)." },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 20." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ category, search, includeArchived, page, limit }, ctx) {
      const all = (await listAllCategories()).filter((c) => canViewCategory(c, ctx));
      let categoryIds = all.map((c) => c.categoryId);
      let nameById = new Map(all.map((c) => [Number(c.categoryId), c.name]));
      if (category) {
        const resolved = await resolveCategory(category);
        if (!resolved || !canViewCategory(resolved, ctx)) throw new ToolError(`No forum category matches "${category}".`);
        categoryIds = [resolved.categoryId];
        nameById.set(Number(resolved.categoryId), resolved.name);
      }
      const { discussions } = await getRecentDiscussions({
        categoryIds,
        page: page || 1,
        perPage: limit || 20,
        includeArchived: Boolean(includeArchived),
      });
      const needle = search ? String(search).toLowerCase() : null;
      return discussions
        .filter((d) => !needle || String(d.title || "").toLowerCase().includes(needle))
        .map((d) => discussionView(d, nameById.get(Number(d.categoryId))));
    },
  },
  {
    name: "forums_get_discussion",
    title: "Read a forum discussion",
    feature: "forums",
    permission: NODE,
    description: "A discussion and its posts (original post first, then replies) as plain text.",
    inputSchema: {
      type: "object",
      properties: {
        discussionId: { type: "integer", minimum: 1 },
        lastPosts: { type: "integer", minimum: 1, maximum: 200, description: "How many recent posts (default 50)." },
        includeHtml: {
          type: "boolean",
          description: "Also return each post's stored HTML. Use before forums_edit_post so an edit keeps images, links and formatting.",
        },
      },
      required: ["discussionId"],
    },
    annotations: { readOnlyHint: true },
    async handler({ discussionId, lastPosts, includeHtml }, ctx) {
      const found = await findOpenDiscussion(discussionId, ctx);
      const posts = await getDiscussionPosts(discussionId);
      return {
        discussion: discussionView(found.discussion, found.category?.name),
        posts: posts.slice(-(lastPosts || 50)).map((p) =>
          compact({
            postId: p.postId,
            by: p.user?.username || (p.userId ? `user ${p.userId}` : undefined),
            original: p.isOriginal ? true : undefined,
            at: p.createdAt,
            text: toText(p.content),
            html: includeHtml ? p.content : undefined,
          })
        ),
      };
    },
  },
  {
    name: "forums_create_discussion",
    title: "Start a forum discussion",
    feature: "forums",
    permission: NODE,
    description:
      "Start a new discussion in a category as you. Published immediately unless draft is true: a draft is visible " +
      "only to you and staff until it is published (schedule that with a forum_publish scheduler action, or publish " +
      "it from the site). Content is plain text (blank lines separate paragraphs) or simple HTML. Confirm the " +
      "wording with the user first, since a published discussion is public.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "Category id, slug or name." },
        title: { type: "string", maxLength: 255 },
        content: { type: "string", description: "Body text (plain text or simple HTML)." },
        draft: { type: "boolean", description: "Save as a draft instead of publishing (default false)." },
        idempotencyKey: {
          type: "string",
          description: "Optional client key: if the same key is sent again within 10 minutes, the original result is returned.",
        },
      },
      required: ["category", "title", "content"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ category, title, content, draft = false, idempotencyKey }, ctx) {
      const prior = checkIdempotency(idempotencyKey, idempotencyScope(ctx, "forums_create_discussion"));
      if (prior) return prior;
      const resolved = await resolveCategory(category);
      if (!resolved || !canViewCategory(resolved, ctx)) throw new ToolError(`No forum category matches "${category}".`);
      if (!canPostInCategory(resolved, ctx)) {
        throw new ToolError(`You don't have permission to post in ${resolved.name}.`);
      }
      if (await hasActiveWebBan(ctx.user.userId)) {
        throw new ToolError("Your account is banned from posting on the website.");
      }
      if (!String(title || "").trim()) throw new ToolError("A title is required.");
      if (!String(content || "").trim()) throw new ToolError("The discussion body is empty.");
      const row = await createDiscussion({
        categoryId: resolved.categoryId,
        userId: ctx.user.userId,
        title: String(title).trim(),
        content: textToHtml(content),
        status: draft ? "draft" : "published",
      });
      await generateLog(ctx.user.userId, "SUCCESS", "FORUM", `Created ${draft ? "draft " : ""}discussion ${row.discussionId} (MCP)`).catch(() => {});
      // Drafts are logged when they are published, as on the website.
      if (!draft) {
        logForumEvent({
          action: "create",
          title: "New Discussion Created",
          discussion: row,
          actor: mcpActor(ctx),
          actorField: "Author",
          category: resolved.name,
          content: textToHtml(content),
          uuid: ctx.user.uuid,
        });
      }
      const result = { message: draft ? "Draft saved (not public yet)." : "Discussion posted.", discussion: discussionView(row, resolved.name) };
      storeIdempotency(idempotencyKey, result, idempotencyScope(ctx, "forums_create_discussion"));
      return result;
    },
  },
  {
    name: "forums_publish",
    title: "Publish a draft discussion",
    feature: "forums",
    permission: NODE,
    description:
      "Publish a draft forum discussion in place, keeping its id and URL. Its createdAt is reset to now so it appears " +
      "as a new post. Only works on drafts. Confirm with the user first, since it becomes public immediately.",
    inputSchema: {
      type: "object",
      properties: { discussionId: { type: "integer", minimum: 1 } },
      required: ["discussionId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ discussionId }, ctx) {
      const found = await getDiscussionWithCategory(discussionId);
      if (!found) throw new ToolError(`Discussion #${discussionId} not found.`);
      if (found.discussion.status !== "draft") {
        throw new ToolError(`Discussion #${discussionId} is ${found.discussion.status}, not a draft.`);
      }
      // The website's rule: a draft is published by its author or a moderator.
      const isAuthor = Number(found.discussion.createdBy) === Number(ctx.user.userId);
      if (!isAuthor && !holdsAny(ctx.user, [MODERATE])) {
        throw new ToolError(`You can only publish your own drafts unless you hold ${MODERATE}.`);
      }
      if (await hasActiveWebBan(ctx.user.userId)) {
        throw new ToolError("Your account is banned from posting on the website.");
      }
      await publishDiscussion(discussionId);
      await generateLog(ctx.user.userId, "SUCCESS", "FORUM", `Published draft discussion ${discussionId} (MCP)`).catch(() => {});
      logForumEvent({
        action: "create",
        title: "Discussion Published",
        discussion: found.discussion,
        actor: mcpActor(ctx),
        actorField: "Published By",
        category: found.category?.name,
        uuid: ctx.user.uuid,
      });
      const refreshed = await getDiscussionWithCategory(discussionId);
      return { message: "Discussion published.", discussion: discussionView(refreshed?.discussion || found.discussion, (refreshed || found).category?.name) };
    },
  },
  {
    name: "forums_reply",
    title: "Reply to a forum discussion",
    feature: "forums",
    permission: NODE,
    description: "Post a reply on a discussion as you. Content is plain text or simple HTML. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        discussionId: { type: "integer", minimum: 1 },
        content: { type: "string", description: "Reply text (plain text or simple HTML)." },
        replyToPostId: { type: "integer", minimum: 1, description: "Optional: the post this reply answers." },
      },
      required: ["discussionId", "content"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ discussionId, content, replyToPostId }, ctx) {
      const found = await findOpenDiscussion(discussionId, ctx);
      if (await hasActiveWebBan(ctx.user.userId)) {
        throw new ToolError("Your account is banned from posting on the website.");
      }
      const status = found.discussion.status;
      if (status && status !== "published") throw new ToolError(`Discussion #${discussionId} is not published yet.`);
      if (found.discussion.isLocked) throw new ToolError(`Discussion #${discussionId} is locked.`);
      if (found.discussion.isArchived && !holdsAny(ctx.user, [MODERATE])) {
        throw new ToolError(`Discussion #${discussionId} is archived.`);
      }
      if (!String(content || "").trim()) throw new ToolError("The reply is empty.");
      if (replyToPostId) {
        const target = await getPostById(replyToPostId);
        if (!target || Number(target.discussionId) !== Number(discussionId)) {
          throw new ToolError(`Post #${replyToPostId} is not in discussion #${discussionId}.`);
        }
      }
      const postId = await createReply({
        discussionId,
        userId: ctx.user.userId,
        content: textToHtml(content),
        replyToPostId: replyToPostId || null,
      });
      await generateLog(ctx.user.userId, "SUCCESS", "FORUM", `Replied on discussion ${discussionId} (MCP)`).catch(() => {});
      logForumEvent({
        action: "reply",
        title: "New Reply Posted",
        discussion: found.discussion,
        description: `Reply to **${found.discussion.title || `Discussion #${discussionId}`}**`,
        actor: mcpActor(ctx),
        actorField: "Author",
        category: found.category?.name,
        content: textToHtml(content),
        postId,
        uuid: ctx.user.uuid,
      });
      const refreshed = await getDiscussionWithCategory(discussionId);
      return {
        message: "Reply posted.",
        postId,
        discussion: discussionView(refreshed?.discussion || found.discussion, (refreshed || found).category?.name),
      };
    },
  },
  {
    name: "forums_edit_post",
    title: "Edit a forum post",
    feature: "forums",
    permission: NODE,
    description:
      "Edit a post in place, keeping its link. Give discussionId to edit a discussion's title and/or opening post, or " +
      "postId to edit any post (a reply, or the opening post). Allowed for the post's author and forum moderators, as " +
      "on the website. content REPLACES the whole post: call forums_get_discussion with includeHtml first and send " +
      "back the full HTML with your change, or images and formatting are lost. Plain text (blank lines between " +
      "paragraphs) is also accepted. The previous version is kept in the post's revision history, and a bridged " +
      "Discord post is updated too. Confirm the change with the user first, since it is public.",
    inputSchema: {
      type: "object",
      properties: {
        discussionId: { type: "integer", minimum: 1, description: "Edit this discussion's title and/or opening post." },
        postId: { type: "integer", minimum: 1, description: "Edit this post (reply or opening post)." },
        title: { type: "string", maxLength: 255, description: "New discussion title (discussion or opening post only)." },
        content: { type: "string", description: "The complete new post body: HTML from forums_get_discussion with your edits, or plain text." },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ discussionId, postId, title, content }, ctx) {
      if (!discussionId && !postId) throw new ToolError("Give a discussionId or a postId.");
      const newTitle = title === undefined ? undefined : String(title).trim();
      const hasContent = content !== undefined && content !== null;
      if (newTitle === undefined && !hasContent) throw new ToolError("Nothing to change: give a title and/or content.");
      if (newTitle !== undefined && !newTitle) throw new ToolError("The title cannot be empty.");
      if (hasContent && !String(content).trim()) throw new ToolError("The post body cannot be empty.");

      let post = null;
      if (postId) {
        post = await getPostById(postId);
        if (!post) throw new ToolError(`Post #${postId} not found.`);
        if (discussionId && Number(post.discussionId) !== Number(discussionId)) {
          throw new ToolError(`Post #${postId} is not in discussion #${discussionId}.`);
        }
      }
      const targetDiscussionId = post ? post.discussionId : discussionId;
      const found = await getDiscussionWithCategory(targetDiscussionId);
      if (!found) throw new ToolError(`Discussion #${targetDiscussionId} not found.`);

      const isOpening = !post || Boolean(post.isOriginal);
      if (newTitle !== undefined && !isOpening) {
        throw new ToolError("Only a discussion (or its opening post) has a title; a reply cannot be retitled.");
      }

      // Same rule as the website: the author, or a forum moderator.
      const authorId = isOpening ? found.discussion.createdBy : post.userId;
      const isAuthor = Number(authorId) === Number(ctx.user?.userId);
      if (!isAuthor && !holdsAny(ctx.user, [MODERATE])) {
        throw new ToolError(`You can only edit your own posts unless you hold ${MODERATE}.`);
      }
      if (await hasActiveWebBan(ctx.user.userId)) {
        throw new ToolError("You are currently banned and cannot edit forum posts.");
      }

      const html = hasContent ? textToHtml(content) : undefined;
      if (isOpening) {
        await updateDiscussion(targetDiscussionId, { title: newTitle, content: html, editorUserId: ctx.user.userId });
      } else {
        await updatePost(post.postId, { content: html, editorUserId: ctx.user.userId });
      }

      const what = isOpening ? `discussion ${targetDiscussionId}` : `post ${post.postId} in discussion ${targetDiscussionId}`;
      await generateLog(ctx.user.userId, "SUCCESS", "FORUM", `Edited ${what} (MCP)`).catch(() => {});
      const refreshed = await getDiscussionWithCategory(targetDiscussionId);
      const logged = refreshed?.discussion || found.discussion;
      logForumEvent({
        action: "edit",
        title: isOpening ? "Discussion Edited" : "Reply Edited",
        discussion: logged,
        description: isOpening ? undefined : `Reply in **${logged.title || `Discussion #${targetDiscussionId}`}**`,
        actor: mcpActor(ctx),
        actorField: "Edited By",
        category: isOpening ? (refreshed || found).category?.name : undefined,
        content: hasContent ? html : undefined,
        postId: isOpening ? undefined : post.postId,
        uuid: ctx.user.uuid,
      });
      return {
        message: isOpening ? "Discussion updated." : "Post updated.",
        discussion: discussionView(refreshed?.discussion || found.discussion, (refreshed || found).category?.name),
      };
    },
  },
  {
    name: "forums_set_flags",
    title: "Lock, pin or archive a discussion",
    feature: "forums",
    permission: [MODERATE, LOCK, STICKY, ARCHIVE],
    description:
      "Set a discussion's flags. locked stops new replies, pinned keeps it at the top of its category, archived hides it " +
      "from the default list. Pass only the flags you want to change.",
    inputSchema: {
      type: "object",
      properties: {
        discussionId: { type: "integer", minimum: 1 },
        locked: { type: "boolean" },
        pinned: { type: "boolean" },
        archived: { type: "boolean" },
      },
      required: ["discussionId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ discussionId, locked, pinned, archived }, ctx) {
      const found = await getDiscussionWithCategory(discussionId);
      if (!found) throw new ToolError(`Discussion #${discussionId} not found.`);
      const flags = compact({ isLocked: locked, isSticky: pinned, isArchived: archived });
      if (!Object.keys(flags).length) throw new ToolError("Pass at least one of locked, pinned or archived.");
      if (locked !== undefined) requireAny(ctx.user, [LOCK, MODERATE], "lock or unlock discussions");
      if (pinned !== undefined) requireAny(ctx.user, [STICKY, MODERATE], "pin or unpin discussions");
      if (archived !== undefined) requireAny(ctx.user, [ARCHIVE, MODERATE], "archive or unarchive discussions");
      const updated = await setDiscussionFlags(discussionId, flags);
      await generateLog(ctx.user.userId, "SUCCESS", "FORUM", `Set flags on discussion ${discussionId} (MCP)`).catch(() => {});
      // Only log what actually changed, one entry per flag, as the website does.
      const changed = Object.fromEntries(
        Object.entries(flags).filter(([k, v]) => Boolean(found.discussion?.[k]) !== Boolean(v))
      );
      for (const action of flagActions(changed)) {
        logForumEvent({ action, title: FLAG_ACTION_LABELS[action], discussion: found.discussion, actor: mcpActor(ctx), uuid: ctx.user.uuid });
      }
      return { message: "Discussion updated.", discussion: discussionView(updated, found.category?.name) };
    },
  },
  {
    name: "forums_move",
    title: "Move a discussion",
    feature: "forums",
    permission: [MODERATE],
    description: "Move a discussion to another category (by id, slug or name).",
    inputSchema: {
      type: "object",
      properties: {
        discussionId: { type: "integer", minimum: 1 },
        category: { type: "string", description: "Destination category id, slug or name." },
      },
      required: ["discussionId", "category"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ discussionId, category }, ctx) {
      const found = await getDiscussionWithCategory(discussionId);
      if (!found) throw new ToolError(`Discussion #${discussionId} not found.`);
      const dest = await resolveCategory(category);
      if (!dest) throw new ToolError(`No forum category matches "${category}".`);
      await moveDiscussion(discussionId, dest.categoryId);
      await generateLog(ctx.user.userId, "SUCCESS", "FORUM", `Moved discussion ${discussionId} to category ${dest.categoryId} (MCP)`).catch(() => {});
      const moved = (await getDiscussionWithCategory(discussionId))?.discussion || found.discussion;
      logForumEvent({
        action: "move",
        title: "Discussion Moved",
        discussion: moved,
        description: `**${moved.title || `Discussion #${discussionId}`}** moved from ${found.category?.name || "its category"} to ${dest.name}`,
        actor: mcpActor(ctx),
        actorField: "Moved By",
        uuid: ctx.user.uuid,
      });
      return { message: `Moved to ${dest.name}.`, discussion: discussionView(moved, dest.name) };
    },
  },
  {
    name: "forums_schedule_change",
    title: "Schedule a discussion change",
    feature: "forums",
    permission: [MODERATE, LOCK, STICKY, ARCHIVE],
    description:
      "Schedule a discussion to be unlocked, unarchived, pinned, locked or moved at a set time, for example opening a " +
      "competition thread at launch. Creates a one-off scheduler job (forum_set_flags and/or forum_move actions), or " +
      "adds the steps to an existing job with addToJobId so they run alongside its announcement. Pass only the flags " +
      "to change. at must be at least 15 minutes away. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        discussionId: { type: "integer", minimum: 1 },
        at: { type: "string", description: "ISO 8601 date-time with offset, e.g. 2026-12-02T08:00:00+11:00. Not needed with addToJobId." },
        locked: { type: "boolean" },
        pinned: { type: "boolean" },
        archived: { type: "boolean" },
        category: { type: "string", description: "Move it to this category (id, slug or name) at that time." },
        addToJobId: { type: "integer", minimum: 1, description: "Add the steps to this existing scheduler job instead of creating one." },
        timezone: { type: "string", description: "IANA time zone for a new job (default Australia/Sydney)." },
      },
      required: ["discussionId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ discussionId, at, locked, pinned, archived, category, addToJobId, timezone }, ctx) {
      const found = await getDiscussionWithCategory(discussionId);
      if (!found) throw new ToolError(`Discussion #${discussionId} not found.`);
      const actions = [];
      const flags = compact({ locked, pinned, archived });
      if (Object.keys(flags).length) {
        actions.push({ actionType: "forum_set_flags", payload: { discussionId: Number(discussionId), ...flags } });
      }
      let dest = null;
      if (category !== undefined && category !== null && category !== "") {
        dest = await resolveCategory(category);
        if (!dest) throw new ToolError(`No forum category matches "${category}".`);
        actions.push({ actionType: "forum_move", payload: { discussionId: Number(discussionId), categoryId: dest.categoryId } });
      }
      if (!actions.length) throw new ToolError("Pass at least one of locked, pinned, archived or category.");

      const { actionPermissionErrors } = await import("../../scheduler/actionPermissions.mjs");
      const denied = await actionPermissionErrors(actions, ctx.user?.permissions || []);
      if (denied.length) throw new ToolError(denied.join(" "));

      const title = found.discussion?.title || `#${discussionId}`;
      if (addToJobId) {
        const { schedulerTools } = await import("./scheduler.mjs");
        const add = schedulerTools.find((t) => t.name === "scheduler_add_actions");
        const out = await add.handler({ id: addToJobId, actions }, ctx);
        return {
          message: `Discussion #${discussionId} will change when job ${addToJobId} runs.`,
          jobId: addToJobId,
          nextRunAt: out.job?.nextRunAt,
          steps: out.steps,
          manage: siteUrl(`/dashboard/scheduler/edit?id=${addToJobId}`),
        };
      }
      if (!at) throw new ToolError("Pass at, or addToJobId to add the steps to an existing job.");
      const when = parseDateTime(at, "at");
      const { createJob, getJob } = await import("../../../services/schedulerJobService.mjs");
      let jobId;
      try {
        jobId = await createJob(
          {
            title: `Forum thread #${discussionId}: ${title}`.slice(0, 190),
            description: "Created by forums_schedule_change.",
            enabled: true,
            scheduleType: "once",
            runAt: when.toISOString(),
            timezone: timezone || "Australia/Sydney",
            actions,
          },
          ctx.user.userId,
          { minLeadMinutes: 15 }
        );
      } catch (error) {
        throw new ToolError(error?.errors?.join(" ") || error?.message || String(error));
      }
      await generateLog(ctx.user.userId, "SUCCESS", "FORUM", `Scheduled a change to discussion ${discussionId} (job ${jobId}, MCP)`).catch(() => {});
      const job = await getJob(jobId);
      return {
        message: `Discussion #${discussionId} will change at ${when.toISOString()}.`,
        jobId,
        nextRunAt: job?.nextRunAt || when.toISOString(),
        actions: actions.map((a) => a.actionType),
        manage: siteUrl(`/dashboard/scheduler/edit?id=${jobId}`),
      };
    },
  },
  {
    name: "forums_delete",
    title: "Delete a forum discussion",
    feature: "forums",
    permission: NODE,
    description: "Permanently delete a discussion and all its posts. To hide it instead, archive it with forums_set_flags.",
    inputSchema: {
      type: "object",
      properties: { discussionId: { type: "integer", minimum: 1 } },
      required: ["discussionId"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    async handler({ discussionId }, ctx) {
      const found = await getDiscussionWithCategory(discussionId);
      if (!found) throw new ToolError(`Discussion #${discussionId} not found.`);
      // Same rule as the website: moderators, or the discussion's own author.
      const isAuthor = Number(found.discussion?.createdBy) === Number(ctx.user?.userId);
      if (!isAuthor && !holdsAny(ctx.user, [MODERATE])) {
        throw new ToolError(`You don't have permission to delete this discussion (needs ${MODERATE}, or be its author).`);
      }
      await deleteDiscussion(discussionId);
      await generateLog(ctx.user.userId, "WARNING", "FORUM", `Deleted discussion ${discussionId} (MCP)`).catch(() => {});
      logForumEvent({
        action: "delete",
        title: "Discussion Deleted",
        discussion: found.discussion,
        actor: mcpActor(ctx),
        actorField: "Deleted By",
        category: found.category?.name,
        uuid: ctx.user.uuid,
      });
      return { message: "Discussion deleted." };
    },
  },
  {
    name: "forums_get_poll",
    title: "Read a discussion's poll",
    feature: "forums",
    permission: NODE,
    description: "The choice poll attached to a discussion, with each option's vote count and share. Returns poll: null when the discussion has no choice poll.",
    inputSchema: {
      type: "object",
      properties: { discussionId: { type: "integer", minimum: 1 } },
      required: ["discussionId"],
    },
    annotations: { readOnlyHint: true },
    async handler({ discussionId }, ctx) {
      await findOpenDiscussion(discussionId, ctx);
      const poll = await getPollByDiscussionId(discussionId, null);
      if (!poll) return { poll: null };
      return {
        poll: compact({
          question: poll.question,
          open: poll.isOpen,
          allowMultiple: poll.allowMultiple || undefined,
          showVoters: poll.showVoters || undefined,
          expiresAt: poll.expiresAt || undefined,
          totalVotes: poll.totalVotes,
          options: poll.options.map((o) =>
            compact({ label: o.label, votes: o.voteCount, percent: o.percentage })
          ),
        }),
      };
    },
  },
  {
    name: "forums_get_time_poll",
    title: "Read a discussion's time poll",
    feature: "forums",
    permission: NODE,
    description:
      "The availability / scheduling (time) poll attached to a discussion: its window, when it closes, how many people have responded, and the best-scoring slots as absolute UTC times. Returns timePoll: null when the discussion has no time poll.",
    inputSchema: {
      type: "object",
      properties: { discussionId: { type: "integer", minimum: 1 } },
      required: ["discussionId"],
    },
    annotations: { readOnlyHint: true },
    async handler({ discussionId }, ctx) {
      await findOpenDiscussion(discussionId, ctx);
      const tp = await getTimePollByDiscussionId(discussionId, null);
      if (!tp) return { timePoll: null };
      const slots = tp.slots || [];
      return {
        timePoll: compact({
          question: tp.question,
          mode: tp.mode,
          open: tp.isOpen,
          closesAt: tp.expiresAt || undefined,
          organizerTimeZone: tp.organizerTimeZone,
          slotMinutes: tp.slotMinutes,
          slotCount: slots.length,
          firstSlotUtc: slots.length ? slots[0].startUtc : undefined,
          lastSlotUtc: slots.length ? slots[slots.length - 1].startUtc : undefined,
          totalRespondents: tp.totalRespondents,
          respondents: (tp.respondents || []).map((r) =>
            compact({ username: r.username, timeZone: r.zone })
          ),
          bestSlots: (tp.best || []).map((b) =>
            compact({ startUtc: b.startUtc, free: b.yes, maybe: b.maybe, score: b.score })
          ),
        }),
      };
    },
  },
];
