/**
 * lib/ical.mjs
 *
 * Minimal iCalendar (RFC 5545) renderer for event exports. No dependencies.
 */

const PROD_ID = "-//Zander//Events//EN";

function icsTimestamp(date) {
  return new Date(date).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function nowStamp() {
  return icsTimestamp(new Date());
}

function escapeText(text) {
  if (!text) return "";
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function stripHtml(html) {
  if (!html) return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function foldLine(line) {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const parts = [];
  let pos = 0;
  let first = true;
  while (pos < bytes.length) {
    const maxLen = first ? 75 : 74;
    let end = Math.min(pos + maxLen, bytes.length);
    while (end > pos + 1 && (bytes[end] & 0xc0) === 0x80) end--;
    parts.push((first ? "" : " ") + bytes.slice(pos, end).toString("utf8"));
    pos = end;
    first = false;
  }
  return parts.join("\r\n");
}

function buildLocation(event) {
  const parts = [];
  if (event.locationLabel) parts.push(event.locationLabel);
  if (event.serverName) parts.push(event.serverName);
  if (event.serverIp) parts.push(event.serverIp);
  return parts.join(" - ");
}

/**
 * Render one VEVENT block.
 */
function renderEvent(event, siteUrl) {
  const uid = `event-${event.eventId}@${siteUrl.replace(/^https?:\/\//, "")}`;
  const url = `${siteUrl}/events/${event.slug}`;
  const description = stripHtml(event.description);
  const location = buildLocation(event);

  const lines = [
    "BEGIN:VEVENT",
    foldLine(`UID:${uid}`),
    foldLine(`DTSTAMP:${nowStamp()}`),
    foldLine(`DTSTART:${icsTimestamp(event.startAt)}`),
    foldLine(`DTEND:${icsTimestamp(event.endAt)}`),
    foldLine(`SUMMARY:${escapeText(event.title)}`),
  ];

  if (description) lines.push(foldLine(`DESCRIPTION:${escapeText(description)}`));
  if (location) lines.push(foldLine(`LOCATION:${escapeText(location)}`));
  lines.push(foldLine(`URL:${url}`));
  if (event.status === "cancelled") lines.push("STATUS:CANCELLED");
  lines.push("END:VEVENT");

  return lines.join("\r\n");
}

/**
 * Render a full VCALENDAR with one event.
 */
export function renderSingleEvent(event, siteUrl, siteName) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    foldLine(`PRODID:${PROD_ID}`),
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    foldLine(`X-WR-CALNAME:${escapeText(siteName)}`),
    renderEvent(event, siteUrl),
    "END:VCALENDAR",
  ];
  return lines.join("\r\n") + "\r\n";
}

/**
 * Render a VCALENDAR feed with many events.
 */
export function renderEventFeed(events, siteUrl, siteName) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    foldLine(`PRODID:${PROD_ID}`),
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    foldLine(`X-WR-CALNAME:${escapeText(siteName)} Events`),
    `REFRESH-INTERVAL;VALUE=DURATION:PT1H`,
    `X-PUBLISHED-TTL:PT1H`,
  ];

  for (const event of events) {
    lines.push(renderEvent(event, siteUrl));
  }

  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
