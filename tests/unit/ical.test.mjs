import { describe, it, expect } from "vitest";
import { renderSingleEvent, renderEventFeed } from "../../lib/ical.mjs";

const SITE_URL = "https://example.com";
const SITE_NAME = "Test Community";

function makeEvent(overrides = {}) {
  return {
    eventId: 42,
    title: "Build Battle",
    slug: "build-battle-2026-12-20",
    description: "<p>A fun <strong>build battle</strong> for everyone!</p>",
    startAt: new Date("2026-12-20T18:00:00Z"),
    endAt: new Date("2026-12-20T20:00:00Z"),
    locationLabel: "Creative Server",
    serverName: "creative-01",
    serverIp: "play.example.com",
    status: "published",
    visibility: "public",
    ...overrides,
  };
}

describe("renderSingleEvent", () => {
  it("produces valid VCALENDAR with CRLF line endings", () => {
    const ics = renderSingleEvent(makeEvent(), SITE_URL, SITE_NAME);

    expect(ics).toContain("BEGIN:VCALENDAR\r\n");
    expect(ics).toContain("END:VCALENDAR\r\n");
    expect(ics).toContain("VERSION:2.0\r\n");
    expect(ics).toContain("METHOD:PUBLISH\r\n");
  });

  it("includes event title, start, end, and URL", () => {
    const ics = renderSingleEvent(makeEvent(), SITE_URL, SITE_NAME);

    expect(ics).toContain("SUMMARY:Build Battle");
    expect(ics).toContain("DTSTART:20261220T180000Z");
    expect(ics).toContain("DTEND:20261220T200000Z");
    expect(ics).toContain("URL:https://example.com/events/build-battle-2026-12-20");
  });

  it("strips HTML from description", () => {
    const ics = renderSingleEvent(makeEvent(), SITE_URL, SITE_NAME);

    expect(ics).toContain("DESCRIPTION:A fun build battle for everyone!");
    expect(ics).not.toContain("<p>");
    expect(ics).not.toContain("<strong>");
  });

  it("builds location from label, server name, and IP", () => {
    const ics = renderSingleEvent(makeEvent(), SITE_URL, SITE_NAME);

    expect(ics).toContain("LOCATION:Creative Server - creative-01 - play.example.com");
  });

  it("generates a stable UID per event", () => {
    const ics = renderSingleEvent(makeEvent(), SITE_URL, SITE_NAME);

    expect(ics).toContain("UID:event-42@example.com");
  });

  it("includes CANCELLED status for cancelled events", () => {
    const ics = renderSingleEvent(makeEvent({ status: "cancelled" }), SITE_URL, SITE_NAME);

    expect(ics).toContain("STATUS:CANCELLED");
  });

  it("omits CANCELLED status for published events", () => {
    const ics = renderSingleEvent(makeEvent(), SITE_URL, SITE_NAME);

    expect(ics).not.toContain("STATUS:");
  });

  it("handles null description and location gracefully", () => {
    const event = makeEvent({
      description: null,
      locationLabel: null,
      serverName: null,
      serverIp: null,
    });
    const ics = renderSingleEvent(event, SITE_URL, SITE_NAME);

    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("SUMMARY:Build Battle");
    expect(ics).not.toContain("DESCRIPTION:");
    expect(ics).not.toContain("LOCATION:");
  });

  it("escapes special characters in text fields", () => {
    const event = makeEvent({
      title: "Build; Battle, Season 3\\4",
      description: "Line one\nLine two",
    });
    const ics = renderSingleEvent(event, SITE_URL, SITE_NAME);

    expect(ics).toContain("SUMMARY:Build\\; Battle\\, Season 3\\\\4");
    expect(ics).toContain("DESCRIPTION:Line one\\nLine two");
  });

  it("includes site name in X-WR-CALNAME", () => {
    const ics = renderSingleEvent(makeEvent(), SITE_URL, SITE_NAME);

    expect(ics).toContain("X-WR-CALNAME:Test Community");
  });
});

describe("renderEventFeed", () => {
  it("renders multiple events in one VCALENDAR", () => {
    const events = [
      makeEvent({ eventId: 1, title: "Event A", slug: "event-a" }),
      makeEvent({ eventId: 2, title: "Event B", slug: "event-b" }),
      makeEvent({ eventId: 3, title: "Event C", slug: "event-c" }),
    ];
    const ics = renderEventFeed(events, SITE_URL, SITE_NAME);

    const veventCount = (ics.match(/BEGIN:VEVENT/g) || []).length;
    expect(veventCount).toBe(3);
    expect(ics).toContain("SUMMARY:Event A");
    expect(ics).toContain("SUMMARY:Event B");
    expect(ics).toContain("SUMMARY:Event C");
  });

  it("includes feed-specific headers", () => {
    const ics = renderEventFeed([], SITE_URL, SITE_NAME);

    expect(ics).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT1H");
    expect(ics).toContain("X-PUBLISHED-TTL:PT1H");
    expect(ics).toContain("X-WR-CALNAME:Test Community Events");
  });

  it("handles empty event list", () => {
    const ics = renderEventFeed([], SITE_URL, SITE_NAME);

    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("END:VCALENDAR");
    expect(ics).not.toContain("BEGIN:VEVENT");
  });
});
