/** The notificationType stored for forum replies. */
export const FORUM_REPLY_NOTIFICATION = "forum_reply";

/** The notificationType stored when someone is mentioned by name. */
export const FORUM_MENTION_NOTIFICATION = "forum_mention";

/**
 * Link to one reply. The slug is left out so the stored link survives a title
 * change, and so notifications for a discussion can be found by prefix.
 */
export function forumReplyUrl(discussionId, postId) {
  return `${forumReplyUrlPrefix(discussionId)}${postId}`;
}

export function forumReplyUrlPrefix(discussionId) {
  return `/forums/discussion/${Number(discussionId)}#post-`;
}
