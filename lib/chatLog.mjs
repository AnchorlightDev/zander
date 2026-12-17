/**
 * Network chat log: every in-game event the proxy reports to the staff
 * chat-log Discord channel (chat lines, joins, leaves, server switches,
 * command spy and private-message spy) goes through one entry shape.
 *
 * POST /api/discord/log takes { type, ...fields }. The older per-type routes
 * (/api/discord/chat, /join, /leave, /switch, /spy/command,
 * /spy/directMessage) are kept as aliases that map their bodies onto this
 * shape, so proxies running an older plugin jar keep logging.
 */

/** Required fields per entry type. */
export const CHAT_LOG_TYPES = Object.freeze({
  chat: ["username", "server", "content"],
  join: ["username"],
  leave: ["username"],
  switch: ["username", "server"],
  command: ["username", "server", "command"],
  directMessage: ["username", "target", "server", "content"],
});

/** Discord allows 2000 characters per message; keep well inside it. */
const MAX_FIELD_LENGTH = 1500;

function asText(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

/**
 * Inline code spans end at the next backtick, so a player-supplied backtick
 * would let the rest of the value escape the span (and render as markdown).
 */
function codeSpan(value) {
  return "`" + value.replace(/`/g, "'") + "`";
}

/**
 * Checks a request body and returns a normalised entry.
 *
 * @param {Record<string, unknown> | null | undefined} body
 * @returns {{ ok: true, entry: { type: string } & Record<string, string> } | { ok: false, message: string }}
 */
export function parseChatLogEntry(body) {
  const type = asText(body?.type);
  const required = CHAT_LOG_TYPES[type];
  if (!required) {
    return {
      ok: false,
      message: `Unknown chat log type "${type.slice(0, 32)}". Expected one of: ${Object.keys(CHAT_LOG_TYPES).join(", ")}.`,
    };
  }

  const entry = { type };
  for (const field of required) {
    const value = asText(body?.[field]);
    if (!value) {
      return { ok: false, message: `${field} is required for a ${type} log entry.` };
    }
    entry[field] = value.length > MAX_FIELD_LENGTH ? `${value.slice(0, MAX_FIELD_LENGTH)}...` : value;
  }
  return { ok: true, entry };
}

/**
 * The Discord line for an entry. Wording matches what the per-type routes
 * have always posted, so the chat-log channel reads the same.
 *
 * @param {{ type: string } & Record<string, string>} entry
 */
export function formatChatLogEntry(entry) {
  switch (entry.type) {
    case "chat":
      return `**${entry.server}** | ${codeSpan(entry.username)} :: ${entry.content}`;
    case "join":
      return `:ballot_box_with_check: | ${codeSpan(entry.username)} has joined the Network.`;
    case "leave":
      return `:negative_squared_cross_mark: | ${codeSpan(entry.username)} has left the Network.`;
    case "switch":
      return `:twisted_rightwards_arrows: | ${codeSpan(entry.username)} switched to ${codeSpan(entry.server)}`;
    case "command":
      return `:floppy_disk: | **${entry.server}** | ${codeSpan(entry.username)} executed command ${codeSpan(entry.command)}`;
    case "directMessage":
      return `:speaking_head: | **${entry.server}** | ${codeSpan(entry.username)} => ${codeSpan(entry.target)}: ${codeSpan(entry.content)}`;
    default:
      throw new Error(`Unknown chat log type: ${entry.type}`);
  }
}

/**
 * Maps a body sent to one of the old per-type routes onto the general shape.
 *
 * @param {string} type
 * @param {Record<string, unknown> | null | undefined} body
 */
export function legacyBodyToEntry(type, body) {
  const b = body || {};
  switch (type) {
    case "command":
      return { type, username: b.username, server: b.server, command: b.command };
    case "directMessage":
      return { type, username: b.usernameFrom, target: b.usernameTo, server: b.server, content: b.directMessage };
    default:
      return { ...b, type };
  }
}
