/**
 * lib/forums/forumMentions.mjs
 *
 * Finding @username in forum posts. Posts are stored as typed; mentions become
 * profile links when a discussion is shown. No database access, so it is
 * unit-testable.
 */
import { replaceHtmlText } from "../htmlSanitize.js";

// Not after a letter, "/" or "." so email addresses and links are left alone.
// Bedrock names start with a dot.
const MENTION = /(?<![\w@/.])@(\.?\w{1,16})(?!\w)/g;

/** People told about one post. More names than this still become links. */
export const MAX_MENTIONS_NOTIFIED = 10;

/** The player's Minecraft head, for showing next to their name. */
export function mentionHeadUrl(uuid) {
  return `https://crafthead.net/helm/${encodeURIComponent(uuid || "steve")}/48`;
}

/** Lower-case names mentioned in a post, each once, in order. */
export function extractMentions(html) {
  const names = new Set();
  replaceHtmlText(html, (text) => {
    for (const [, name] of text.matchAll(MENTION)) names.add(name.toLowerCase());
    return text;
  });
  return [...names];
}

/**
 * Link mentions to profiles, each with the player's head.
 * @param {string} html sanitized post HTML
 * @param {Map<string, {username: string, uuid: string}>} users by lower-case name
 */
export function linkMentions(html, users) {
  return replaceHtmlText(html, (text) =>
    text.replace(MENTION, (match, name) => {
      const user = users.get(name.toLowerCase());
      if (!user) return match;
      const head = `<img src="${mentionHeadUrl(user.uuid)}" alt="" width="18" height="18" loading="lazy">`;
      return `<a href="/profile/${encodeURIComponent(user.username)}" class="forums-mention">${head}@${user.username}</a>`;
    })
  );
}
