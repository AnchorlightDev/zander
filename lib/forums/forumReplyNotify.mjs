/**
 * lib/forums/forumReplyNotify.mjs
 *
 * Tells people about replies to discussions they started or posted in, using
 * the website bell and browser push.
 *
 * Subscribes to the forum event bus, so replies from the website, the Discord
 * bridge and the Claude connector are all covered.
 *
 * Someone with an unread notification for a discussion does not get a second
 * one: the existing notification is refreshed instead, without another push.
 */

import { forumEvents, FORUM_EVENTS } from "./forumEvents.mjs";
import {
  getReplyForNotification,
  getReplyRecipients,
  permissionMatch,
} from "../../controllers/forumController.js";
import {
  createNotificationsForUsers,
  refreshUnreadForumNotifications,
} from "../../controllers/notificationController.js";
import { getUserPermissions } from "../../controllers/userController.js";
import { FORUM_REPLY_NOTIFICATION, forumReplyUrl } from "./forumReplyUrl.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const features = require("../config/features.cjs");

/** Whether someone can still see the category; a failed lookup counts as no. */
async function canViewCategory(user, viewPermission) {
  if (!viewPermission || viewPermission === "@authenticated") return true;
  const permissions = await getUserPermissions(user).catch(() => []);
  return permissionMatch(permissions, viewPermission);
}

export async function notifyReply(event) {
  if (!features.forums || !event?.postId) return;

  const reply = await getReplyForNotification(event.postId);
  if (!reply || reply.isOriginal || reply.status !== "published") return;

  const recipients = [];
  for (const user of await getReplyRecipients(reply.discussionId, reply.userId)) {
    if (await canViewCategory(user, reply.viewPermission)) recipients.push(user.userId);
  }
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

/** Subscribe to forum replies. Idempotent. */
export function startForumReplyNotify() {
  if (subscribed) return;
  subscribed = true;
  forumEvents.on(FORUM_EVENTS.POST_CREATED, (event) =>
    notifyReply(event).catch((error) =>
      console.error("[forumReplyNotify] failed:", error?.message || error)
    )
  );
}
