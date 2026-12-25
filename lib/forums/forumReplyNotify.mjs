/**
 * lib/forums/forumReplyNotify.mjs
 *
 * Tells people about replies to discussions they started or posted in, and
 * about posts that mention them (@username), using the website bell and
 * browser push.
 *
 * Subscribes to the forum event bus, so replies from the website, the Discord
 * bridge and the Claude connector are all covered.
 *
 * Someone with an unread notification for a discussion does not get a second
 * one: the existing notification is refreshed instead, without another push.
 */

import { forumEvents, FORUM_EVENTS } from "./forumEvents.mjs";
import {
  getMentionRecipients,
  getOpeningPost,
  getReplyForNotification,
  getReplyRecipients,
  permissionMatch,
} from "../../controllers/forumController.js";
import {
  createNotificationsForUsers,
  refreshUnreadForumNotifications,
} from "../../controllers/notificationController.js";
import { getUserPermissions } from "../../controllers/userController.js";
import { MAX_MENTIONS_NOTIFIED, extractMentions } from "./forumMentions.mjs";
import { FORUM_MENTION_NOTIFICATION, FORUM_REPLY_NOTIFICATION, forumReplyUrl } from "./forumReplyUrl.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const features = require("../config/features.cjs");

/** Whether someone can still see the category; a failed lookup counts as no. */
async function canViewCategory(user, viewPermission) {
  if (!viewPermission || viewPermission === "@authenticated") return true;
  const permissions = await getUserPermissions(user).catch(() => []);
  return permissionMatch(permissions, viewPermission);
}

/** The ids of those who can see the post's category. */
async function whoCanSee(users, post) {
  const ids = [];
  for (const user of users) {
    if (await canViewCategory(user, post.viewPermission)) ids.push(user.userId);
  }
  return ids;
}

/**
 * Tell the people a post mentions. After an edit, `previousContent` is the old
 * text, and only names it did not have are told.
 * @returns {Promise<number[]>} the users told
 */
async function tellMentioned(post, previousContent = "") {
  const already = new Set(extractMentions(previousContent));
  const names = extractMentions(post.content).filter((name) => !already.has(name)).slice(0, MAX_MENTIONS_NOTIFIED);
  if (!names.length) return [];

  const recipients = await whoCanSee(await getMentionRecipients(names, post.discussionId, post.userId), post);
  if (recipients.length) {
    await createNotificationsForUsers(recipients, {
      notificationType: FORUM_MENTION_NOTIFICATION,
      title: `You were mentioned: ${post.title}`.slice(0, 255),
      message: `${post.author || "Someone"} mentioned you in a post.`,
      url: forumReplyUrl(post.discussionId, post.postId),
    });
  }
  return recipients;
}

/** For a new discussion, or an edited post ({ postId, previousContent }). */
export async function notifyMentions(event) {
  if (!features.forums) return;
  const postId = event?.postId ?? (await getOpeningPost(event.discussionId))?.postId;
  const post = postId && (await getReplyForNotification(postId));
  if (post && post.status === "published") await tellMentioned(post, event.previousContent);
}

export async function notifyReply(event) {
  if (!features.forums || !event?.postId) return;

  const reply = await getReplyForNotification(event.postId);
  if (!reply || reply.isOriginal || reply.status !== "published") return;

  // Someone mentioned by name is not also told there was a reply.
  const mentioned = new Set(await tellMentioned(reply));
  const participants = await getReplyRecipients(reply.discussionId, reply.userId);
  const recipients = await whoCanSee(participants.filter((user) => !mentioned.has(user.userId)), reply);
  if (!recipients.length) return;

  const message = `${reply.author || "Someone"} replied to this discussion.`;
  const refreshed = await refreshUnreadForumNotifications(recipients, reply.discussionId, message);
  const fresh = recipients.filter((userId) => !refreshed.has(userId));

  await createNotificationsForUsers(fresh, {
    notificationType: FORUM_REPLY_NOTIFICATION,
    title: `New reply: ${reply.title}`,
    message,
    url: forumReplyUrl(reply.discussionId, event.postId),
  });
}

let subscribed = false;

/** Subscribe to forum posts and edits. Idempotent. */
export function startForumReplyNotify() {
  if (subscribed) return;
  subscribed = true;
  const on = (name, handler) =>
    forumEvents.on(name, (event) =>
      handler(event).catch((error) => console.error("[forumReplyNotify] failed:", error?.message || error))
    );
  on(FORUM_EVENTS.POST_CREATED, notifyReply);
  on(FORUM_EVENTS.DISCUSSION_CREATED, notifyMentions);
  on(FORUM_EVENTS.POST_UPDATED, notifyMentions);
  on(FORUM_EVENTS.DISCUSSION_UPDATED, async (event) => {
    if (event.contentChanged) await notifyMentions(event);
  });
}
