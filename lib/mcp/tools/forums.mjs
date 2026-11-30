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
  moveDiscussion,
  setDiscussionFlags,
  deleteDiscussion,
} from "../../../controllers/forumController.js";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { compact, holdsAny, requireAny, siteUrl } from "./helpers.mjs";

const NODE = ["zander.web.forums"];

// The website's forum moderation nodes (routes/forumRoutes.js PERMISSIONS).
// zander.web.forums only opens the category dashboard; moderating a thread
// needs the same nodes the website checks.
const MODERATE = "zander.forums.moderate";
const LOCK = "zander.forums.discussion.lock";
const STICKY = "zander.forums.discussion.sticky";
const ARCHIVE = "zander.forums.discussion.archive";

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
    async handler({ category, search, includeArchived, page, limit }) {
      const all = await listAllCategories();
      let categoryIds = all.map((c) => c.categoryId);
      let nameById = new Map(all.map((c) => [Number(c.categoryId), c.name]));
      if (category) {
        const resolved = await resolveCategory(category);
        if (!resolved) throw new ToolError(`No forum category matches "${category}".`);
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
      },
      required: ["discussionId"],
    },
    annotations: { readOnlyHint: true },
    async handler({ discussionId, lastPosts }) {
      const found = await getDiscussionWithCategory(discussionId);
      if (!found) throw new ToolError(`Discussion #${discussionId} not found.`);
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
      "Start a new discussion in a category, published immediately as you. Content is plain text (blank lines separate " +
      "paragraphs) or simple HTML. Confirm the wording with the user first, since it is public.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "Category id, slug or name." },
        title: { type: "string", maxLength: 255 },
        content: { type: "string", description: "Body text (plain text or simple HTML)." },
      },
      required: ["category", "title", "content"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ category, title, content }, ctx) {
      const resolved = await resolveCategory(category);
      if (!resolved) throw new ToolError(`No forum category matches "${category}".`);
      if (!String(title || "").trim()) throw new ToolError("A title is required.");
      if (!String(content || "").trim()) throw new ToolError("The discussion body is empty.");
      const row = await createDiscussion({
        categoryId: resolved.categoryId,
        userId: ctx.user.userId,
        title: String(title).trim(),
        content: textToHtml(content),
      });
      await generateLog(ctx.user.userId, "SUCCESS", "FORUM", `Created discussion ${row.discussionId} (MCP)`).catch(() => {});
      return { message: "Discussion posted.", discussion: discussionView(row, resolved.name) };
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
      const found = await getDiscussionWithCategory(discussionId);
      if (!found) throw new ToolError(`Discussion #${discussionId} not found.`);
      if (found.discussion.isLocked) throw new ToolError(`Discussion #${discussionId} is locked.`);
      if (!String(content || "").trim()) throw new ToolError("The reply is empty.");
      const postId = await createReply({
        discussionId,
        userId: ctx.user.userId,
        content: textToHtml(content),
        replyToPostId: replyToPostId || null,
      });
      await generateLog(ctx.user.userId, "SUCCESS", "FORUM", `Replied on discussion ${discussionId} (MCP)`).catch(() => {});
      return { message: "Reply posted.", postId, url: discussionUrl(found.discussion) };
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
      return { message: `Moved to ${dest.name}.`, discussionId, categoryId: dest.categoryId };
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
      return { message: "Discussion deleted." };
    },
  },
];
