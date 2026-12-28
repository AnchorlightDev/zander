import { describe, it, expect, vi } from "vitest";

const source = {
  eventId: 7, title: "Voice Night", slug: "voice-night", description: "d", eventType: "community",
  startAt: new Date("2027-01-01T10:00:00Z"), endAt: new Date("2027-01-01T11:00:00Z"), timezone: "UTC",
  status: "published", visibility: "public", teaserPublic: true,
  locationType: "discord", locationDiscordChannelId: "123456789012345678", locationLabel: "Voice",
  hosts: [], actions: [], announcements: [], rankAccess: [],
};

const created = [];
const prismaMock = {
  events: {
    findUnique: vi.fn(async ({ where }) => (where.eventId === 7 ? source : null)),
    findFirst: vi.fn(async () => null),
    create: vi.fn(async ({ data }) => { created.push(data); return { eventId: 8, ...data }; }),
  },
  event_audit_logs: { create: vi.fn(async () => ({})) },
};

vi.mock("../../controllers/databaseController.js", () => ({ prisma: prismaMock, default: {} }));
vi.mock("../../controllers/eventAttendeeController.js", () => ({ resetReminders: vi.fn() }));

const { duplicateEvent } = await import("../../services/eventService.js");

describe("duplicateEvent", () => {
  it("keeps the location type and Discord voice channel", async () => {
    const copy = await duplicateEvent(7, 1, "Tester");
    expect(created).toHaveLength(1);
    expect(copy.locationType).toBe("discord");
    expect(copy.locationDiscordChannelId).toBe("123456789012345678");
    expect(copy.status).toBe("draft");
  });
});
