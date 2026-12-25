/**
 * lib/forums/forumSearch.mjs
 *
 * Text handling for forum search. No database import, so it is unit-testable.
 */

const MIN_LENGTH = 2;
const MAX_LENGTH = 100;
const MAX_WORDS = 8;

/** Lower-case and drop accents, matching how the database compares text. */
export function foldText(value) {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/**
 * Turn what someone typed into the words to look for.
 * @returns {{ query: string, words: string[], tooShort: boolean }}
 */
export function parseSearchQuery(raw) {
  const query = (typeof raw === "string" ? raw : "").replace(/\s+/g, " ").trim().slice(0, MAX_LENGTH).trim();
  const words = [...new Set(query.split(" ").filter(Boolean))].slice(0, MAX_WORDS);
  const tooShort = query.length > 0 && query.length < MIN_LENGTH;
  return { query, words: tooShort ? [] : words, tooShort };
}

/** Escape LIKE wildcards so "100%" is searched for literally. */
export function likePattern(word) {
  return `%${String(word).replace(/[\\%_]/g, "\\$&")}%`;
}

/** The same word as it is stored inside saved post HTML. */
export function htmlLikePattern(word) {
  return likePattern(String(word).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
}

/**
 * Whether a post really matches. The database compares raw HTML, so a search
 * for "strong" would otherwise match every post with bold text.
 */
export function postMatches(words, title, text) {
  const foldedTitle = foldText(title);
  const foldedText = foldText(text);
  return (
    words.some((word) => foldedText.includes(foldText(word))) &&
    words.every((word) => foldedText.includes(foldText(word)) || foldedTitle.includes(foldText(word)))
  );
}

/** A short piece of `text` around the first matching word. */
export function searchSnippet(text, words, length = 200) {
  const source = String(text || "");
  if (source.length <= length) return source;
  const lower = source.toLowerCase();
  const hits = words.map((word) => lower.indexOf(word.toLowerCase())).filter((index) => index >= 0);
  let start = Math.max(0, (hits.length ? Math.min(...hits) : 0) - 60);
  if (start > 0) {
    const space = source.indexOf(" ", start);
    if (space >= 0 && space < start + 30) start = space + 1;
  }
  const end = Math.min(source.length, start + length);
  return `${start > 0 ? "..." : ""}${source.slice(start, end).trim()}${end < source.length ? "..." : ""}`;
}

/**
 * Split text into plain and matching parts, so the page can highlight matches
 * while still escaping everything.
 * @returns {{ text: string, match: boolean }[]}
 */
export function highlightParts(text, words) {
  const source = String(text || "");
  if (!source || !words.length) return source ? [{ text: source, match: false }] : [];
  const escaped = [...words]
    .sort((a, b) => b.length - a.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return source
    .split(new RegExp(`(${escaped.join("|")})`, "gi"))
    .map((part, index) => ({ text: part, match: index % 2 === 1 }))
    .filter((part) => part.text);
}
