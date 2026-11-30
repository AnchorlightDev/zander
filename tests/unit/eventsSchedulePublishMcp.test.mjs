import { describe, it, expect, vi, beforeEach } from "vitest";

const event = { eventId: 218, title: "Ornament Competition", status: "draft", startAt: "2026-12-20T09:00:00Z", timezone: "UTC" };
let current = event;
const createJob = vi.fn(async () => 61);

vi.mock("../../services/eventService.js", () => ({
  getEvents: vi.fn(),
  getEventById: vi.fn(async () => current),
}));
vi.mock("../../services/eventTemplateService.js", () => ({ getTemplates: vi.fn(), getDefaultAnnouncements: vi.fn() }));
vi.mock("../../services/schedulerJobService.mjs", () => ({
  createJob,
  getJob: vi.fn(async () => ({ id: 61, nextRunAt: "2026-12-01T22:00:00.000Z" })),
}));

const { eventTools } = await import("../../lib/mcp/tools/events.mjs");
const tool = eventTools.find((t) => t.name === "events_schedule_publish");
const reviewer = { user: { userId: 5, permissions: ["zander.web.events.review"] } };

describe("events_schedule_publish", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    current = event;
  });

  it("is a reviewer tool", async () => {
    expect(tool.permission).toEqual(["zander.web.events.review"]);
    await expect(
      tool.handler({ eventId: 218, publishAt: "2026-12-02T09:00:00+11:00" }, { user: { userId: 9, permissions: ["zander.web.events.edit"] } })
    ).rejects.toThrow(/zander\.web\.events\.review/);
  });

  it("creates a one-off job with an event_publish action, at least 15 minutes out", async () => {
    const out = await tool.handler({ eventId: 218, publishAt: "2026-12-02T09:00:00+11:00", suppressDiscordMessage: true }, reviewer);
    const [input, createdBy, options] = createJob.mock.calls[0];
    expect(createdBy).toBe(5);
    expect(options).toEqual({ minLeadMinutes: 15 });
    expect(input).toMatchObject({
      enabled: true,
      scheduleType: "once",
      runAt: "2026-12-01T22:00:00.000Z",
      actions: [{ actionType: "event_publish", payload: { eventId: 218, suppressDiscordMessage: true } }],
    });
    expect(out).toMatchObject({ jobId: 61 });
    expect(out.manage).toMatch(/\/dashboard\/scheduler\/edit\?id=61$/);
  });

  it("refuses an event that is already live, and a time after the start", async () => {
    current = { ...event, status: "published" };
    await expect(tool.handler({ eventId: 218, publishAt: "2026-12-02T09:00:00+11:00" }, reviewer)).rejects.toThrow(/published/);
    current = event;
    await expect(tool.handler({ eventId: 218, publishAt: "2026-12-21T09:00:00Z" }, reviewer)).rejects.toThrow(/before the event starts/);
    expect(createJob).not.toHaveBeenCalled();
  });

  it("passes the job service's validation errors back", async () => {
    createJob.mockRejectedValueOnce(Object.assign(new Error("x"), { errors: ["The first run must be at least 15 minutes away."] }));
    await expect(tool.handler({ eventId: 218, publishAt: "2026-12-02T09:00:00+11:00" }, reviewer)).rejects.toThrow(/15 minutes/);
  });
});
