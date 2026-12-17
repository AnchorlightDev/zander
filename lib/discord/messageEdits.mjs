/**
 * Telling a real Discord message edit apart from the other messageUpdate events.
 *
 * Discord fires messageUpdate when a link preview (embed) resolves after a
 * message with a link is sent, when embeds are suppressed, and when a message
 * is pinned or its flags change. None of those set a new edited_timestamp;
 * only an author's edit does.
 */

/** Epoch millis of a message's last edit, or null if never edited. */
function editedAt(message) {
  const ts = message?.editedTimestamp;
  return typeof ts === "number" && Number.isFinite(ts) ? ts : null;
}

/**
 * True when the author actually edited the message.
 *
 * With a cached old message: the edit timestamp must have moved and the text
 * must differ. With an uncached (partial) old message there is no "before",
 * so only the edit timestamp can be checked; a message never edited is not
 * an edit, whatever else changed.
 *
 * @param {object | null | undefined} oldMessage
 * @param {object} newMessage
 */
export function isRealEdit(oldMessage, newMessage) {
  const newEdited = editedAt(newMessage);
  if (newEdited === null) return false;

  if (!oldMessage || oldMessage.partial || typeof oldMessage.content !== "string") {
    return true;
  }
  if (editedAt(oldMessage) === newEdited) return false;
  return (oldMessage.content || "") !== (newMessage.content || "");
}

/**
 * For the forum bridge, which also syncs attachment and sticker changes:
 * false when the update is certainly not an author's edit (no edit timestamp,
 * or the timestamp did not move), otherwise defer to the content comparison.
 */
export function isUnfurlOrFlagUpdate(oldMessage, newMessage) {
  const newEdited = editedAt(newMessage);
  if (newEdited === null) return true;
  if (oldMessage && !oldMessage.partial && editedAt(oldMessage) === newEdited) return true;
  return false;
}
