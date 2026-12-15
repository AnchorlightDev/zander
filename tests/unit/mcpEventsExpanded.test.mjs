import { describe, it, expect, vi, beforeEach } from "vitest";

const mockEvent = (overrides = {}) => ({
  eventId: 1,
  title: "Test Event",
  status: "draft",
  startAt: "2026-12-20T10:00:00Z",
  endAt: "2026-12-20T12:00:00Z",
  timezone: "Australia/Sydney",
  visibility: "public",
  ...overrides,
});

const mockGetEventById = vi.fn(async (id) => mockEvent({ eventId: id }));
const mockGetEvents = vi.fn(async () => ({ total: 0, page: 1, events: [] }));
const mockGetTemplates = vi.fn(async () => []);
const mockGetDefaultAnnouncements = vi.fn(async () => []);

vi.mock("../../services/eventService.js", () => ({
  getEvents: (...a) => mockGetEvents(...a),
  getEventById: (...a) => mockGetEventById(...a),
}));

vi.mock("../../services/eventTemplateService.js", () => ({
  getTemplates: (...a) => mockGetTemplates(...a),
  getDefaultAnnouncements: (...a) => mockGetDefaultAnnouncements(...a),
}));

const mockCallApi = vi.fn(async () => ({
  status: 200,
  data: { success: true, message: "OK", data: { eventId: 1 } },
}));

vi.mock("../../lib/mcp/principal.mjs", () => ({
  callApi: (...a) => mockCallApi(...a),
}));

vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));

const { eventTools } = await import("../../lib/mcp/tools/events.mjs");

const publish = eventTools.find((t) => t.name === "events_publish");
const series = eventTools.find((t) => t.name === "events_create_series");
const bulk = eventTools.find((t) => t.name === "events_bulk_update");

const ctx = {
  user: { userId: 1, username: "reviewer", permissions: ["zander.web.events.review"] },
  app: {},
};

beforeEach(() => {
  mockCallApi.mockClear();
  mockGetEventById.mockClear();
  mockGetEventById.mockImplementation(async (id) => mockEvent({ eventId: id }));
});

describe("events_publish", () => {
  it("submits then approves a draft event in one step", async () => {
    mockGetEventById.mockResolvedValue(mockEvent({ status: "draft" }));
    const result = await publish.handler({ eventId: 1 }, ctx);
    expect(result.message).toBeDefined();
    expect(result.event).toBeDefined();
    const urls = mockCallApi.mock.calls.map((c) => c[1].url);
    expect(urls).toContain("/api/events/submit-review");
    expect(urls).toContain("/api/events/approve");
  });

  it("approves a pending_review event directly", async () => {
    mockGetEventById.mockResolvedValue(mockEvent({ status: "pending_review" }));
    await publish.handler({ eventId: 2 }, ctx);
    const urls = mockCallApi.mock.calls.map((c) => c[1].url);
    expect(urls).not.toContain("/api/events/submit-review");
    expect(urls).toContain("/api/events/approve");
  });

  it("publishes an approved event via the publish endpoint", async () => {
    mockGetEventById.mockResolvedValue(mockEvent({ status: "approved" }));
    await publish.handler({ eventId: 3 }, ctx);
    const urls = mockCallApi.mock.calls.map((c) => c[1].url);
    expect(urls).toContain("/api/events/publish");
  });

  it("blocks a rejected event with a clear message", async () => {
    mockGetEventById.mockResolvedValue(mockEvent({ status: "rejected" }));
    await expect(publish.handler({ eventId: 4 }, ctx)).rejects.toThrow("edit and resubmit");
  });

  it("blocks a published event", async () => {
    mockGetEventById.mockResolvedValue(mockEvent({ status: "published" }));
    await expect(publish.handler({ eventId: 5 }, ctx)).rejects.toThrow("cannot be published");
  });

  it("blocks a cancelled event", async () => {
    mockGetEventById.mockResolvedValue(mockEvent({ status: "cancelled" }));
    await expect(publish.handler({ eventId: 6 }, ctx)).rejects.toThrow("cannot be published");
  });

  it("blocks an archived event", async () => {
    mockGetEventById.mockResolvedValue(mockEvent({ status: "archived" }));
    await expect(publish.handler({ eventId: 7 }, ctx)).rejects.toThrow("cannot be published");
  });

  it("rejects without reviewer permission", async () => {
    const noPerms = { ...ctx, user: { ...ctx.user, permissions: ["zander.web.events.edit"] } };
    await expect(publish.handler({ eventId: 1 }, noPerms)).rejects.toThrow("permission");
  });
});

describe("events_create_series", () => {
  it("creates multiple drafts from a dates array", async () => {
    let createCount = 0;
    mockCallApi.mockImplementation(async (app, opts) => {
      if (opts.url === "/api/events/create") {
        createCount++;
        return { status: 200, data: { success: true, data: { eventId: createCount } } };
      }
      return { status: 200, data: { success: true } };
    });
    const result = await series.handler(
      {
        title: "Bible Study Week {n}",
        timezone: "Australia/Sydney",
        dates: [
          { startAt: "2026-12-20T10:00:00+11:00", endAt: "2026-12-20T12:00:00+11:00" },
          { startAt: "2026-12-27T10:00:00+11:00", endAt: "2026-12-27T12:00:00+11:00" },
          { startAt: "2027-01-03T10:00:00+11:00", endAt: "2027-01-03T12:00:00+11:00" },
        ],
      },
      ctx
    );
    expect(result.events.length).toBe(3);
    expect(result.message).toContain("3");
    // Check {n} was replaced: the create API receives titles with numbers.
    const createCalls = mockCallApi.mock.calls.filter((c) => c[1].url === "/api/events/create");
    expect(createCalls[0][1].body.title).toBe("Bible Study Week 1");
    expect(createCalls[2][1].body.title).toBe("Bible Study Week 3");
  });

  it("attaches default announcements to each event", async () => {
    mockGetDefaultAnnouncements.mockResolvedValueOnce([{ label: "default" }]);
    let createCount = 0;
    mockCallApi.mockImplementation(async (app, opts) => {
      if (opts.url === "/api/events/create") {
        createCount++;
        return { status: 200, data: { success: true, data: { eventId: createCount } } };
      }
      return { status: 200, data: { success: true } };
    });
    await series.handler(
      {
        title: "Event",
        timezone: "Australia/Sydney",
        dates: [{ startAt: "2026-12-20T10:00:00+11:00", endAt: "2026-12-20T12:00:00+11:00" }],
      },
      ctx
    );
    const announcementCalls = mockCallApi.mock.calls.filter((c) =>
      c[1].url.includes("announcements/update")
    );
    expect(announcementCalls.length).toBe(1);
  });

  it("skips default announcements when useDefaultAnnouncements is false", async () => {
    mockGetDefaultAnnouncements.mockClear();
    let createCount = 0;
    mockCallApi.mockImplementation(async (app, opts) => {
      if (opts.url === "/api/events/create") {
        createCount++;
        return { status: 200, data: { success: true, data: { eventId: createCount } } };
      }
      return { status: 200, data: { success: true } };
    });
    await series.handler(
      {
        title: "Event",
        timezone: "Australia/Sydney",
        useDefaultAnnouncements: false,
        dates: [{ startAt: "2026-12-20T10:00:00+11:00", endAt: "2026-12-20T12:00:00+11:00" }],
      },
      ctx
    );
    expect(mockGetDefaultAnnouncements).not.toHaveBeenCalled();
  });

  it("rejects an empty dates array", async () => {
    await expect(
      series.handler({ title: "Event", timezone: "UTC", dates: [] }, ctx)
    ).rejects.toThrow("at least one");
  });
});

describe("events_bulk_update", () => {
  it("updates multiple events with the same fields", async () => {
    mockCallApi.mockResolvedValue({ status: 200, data: { success: true, message: "Updated" } });
    const result = await bulk.handler(
      { eventIds: [1, 2, 3], bannerUrl: "https://example.com/banner.png" },
      ctx
    );
    expect(result.events.length).toBe(3);
    expect(result.message).toContain("3");
  });

  it("routes published events to update-published", async () => {
    mockGetEventById.mockResolvedValue(mockEvent({ status: "published" }));
    mockCallApi.mockResolvedValue({ status: 200, data: { success: true, message: "Updated" } });
    await bulk.handler({ eventIds: [10], bannerUrl: "https://example.com/b.png" }, ctx);
    expect(mockCallApi.mock.calls[0][1].url).toBe("/api/events/update-published");
  });

  it("routes draft events to update", async () => {
    mockGetEventById.mockResolvedValue(mockEvent({ status: "draft" }));
    mockCallApi.mockResolvedValue({ status: 200, data: { success: true, message: "Updated" } });
    await bulk.handler({ eventIds: [11], bannerUrl: "https://example.com/b.png" }, ctx);
    expect(mockCallApi.mock.calls[0][1].url).toBe("/api/events/update");
  });

  it("rejects when no fields are given", async () => {
    await expect(bulk.handler({ eventIds: [1] }, ctx)).rejects.toThrow("Nothing to change");
  });
});
