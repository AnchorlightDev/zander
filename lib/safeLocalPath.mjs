/**
 * lib/safeLocalPath.mjs
 *
 * A redirect target taken from a request must be a path on this site.
 * "//evil.com" and "/\evil.com" both start with "/" but browsers treat them as
 * another host, and a line break would split the Location header. Browsers
 * also drop tabs and other control characters before reading a URL, so
 * "/<tab>/evil.com" becomes "//evil.com": none of those are allowed anywhere.
 */
export function isSafeLocalPath(value) {
  return typeof value === "string" && /^\/(?![\/\\])/.test(value) && !/[\x00-\x1f\x7f\\]/.test(value);
}
