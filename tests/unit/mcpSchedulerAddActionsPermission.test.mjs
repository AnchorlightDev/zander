import { describe, it, expect, vi, beforeEach } from "vitest";

// Appending steps to an existing scheduler job needs zander.web.scheduler, even
// when the request arrives through another tool (events_schedule_publish with
// addToJobId calls the scheduler_add_actions handler directly).
const fakeModule = (summary) => ({
  validate: () => [],
  describe: () => summary,
  preview: () => ({ summary, sideEffects: [] }),
});
const MODULES = { broadcast: fakeModule("Broadcast"), event_publish: fakeModule("Publish event") };
vi.mock("../../lib/scheduler/actions/index.mjs", () => ({
  ACTION_TYPES: Object.keys(MODULES),
  getActionModule: (t) => MODULES[t] || null,
  validateAction: () => [],
}));

const jobs = {};
const updateJob = vi.fn(async (id, input) => { jobs[id] = { ...jobs[id], ...input, id }; });
vi.mock("../../services/schedulerJobService.mjs", () => ({
  createJob: vi.fn(async () => 70),
  updateJob,
  getJob: vi.fn(async (id) => (jobs[id] ? structuredClone(jobs[id]) : null)),
  listJobs: vi.fn(),
  setJobEnabled: vi.fn(),
  listRuns: vi.fn(),
}));
vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));
vi.mock("../../services/eventService.js", () => ({
  getEvents: vi.fn(),
  getEventById: vi.fn(async () => ({ eventId: 218, title: "Ornament Competition", status: "draft", startAt: "2026-12-20T09:00:00Z" })),
}));
vi.mock("../../services/eventTemplateService.js", () => ({ getTemplates: vi.fn(), getDefaultAnnouncements: vi.fn() }));

const { schedulerTools } = await import("../../lib/mcp/tools/scheduler.mjs");
const { eventTools } = await import("../../lib/mcp/tools/events.mjs");
const add = schedulerTools.find((t) => t.name === "scheduler_add_actions");
const schedulePublish = eventTools.find((t) => t.name === "events_schedule_publish");

const reviewerOnly = { user: { userId: 5, permissions: ["zander.web.events.review"] } };
const reviewerWithScheduler = { user: { userId: 6, permissions: ["zander.web.events.review", "zander.web.scheduler"] } };

beforeEach(() => {
  vi.clearAllMocks();
  jobs[56] = {
    id: 56,
    title: "Launch announcement",
    enabled: true,
    scheduleType: "once",
    runAt: "2026-12-01T21:00:00.000Z",
    timezone: "Australia/Sydney",
    nextRunAt: "2026-12-01T21:00:00.000Z",
    actions: [{ actionType: "broadcast", payload: { message: "Launch!" }, continueOnError: false }],
  };
});

describe("adding steps to an existing scheduler job", () => {
  it("is refused through events_schedule_publish without zander.web.scheduler", async () => {
    await expect(schedulePublish.handler({ eventId: 218, addToJobId: 56 }, reviewerOnly)).rejects.toThrow(/zander\.web\.scheduler/);
    expect(updateJob).not.toHaveBeenCalled();
    expect(jobs[56].actions).toHaveLength(1);
  });

  it("is refused when the handler is called directly without zander.web.scheduler", async () => {
    const actions = [{ actionType: "event_publish", payload: { eventId: 218 } }];
    await expect(add.handler({ id: 56, actions }, reviewerOnly)).rejects.toThrow(/zander\.web\.scheduler/);
    expect(jobs[56].actions).toHaveLength(1);
  });

  it("still works for a reviewer who holds zander.web.scheduler", async () => {
    const out = await schedulePublish.handler({ eventId: 218, addToJobId: 56 }, reviewerWithScheduler);
    expect(out.jobId).toBe(56);
    expect(jobs[56].actions.map((a) => a.actionType)).toEqual(["broadcast", "event_publish"]);
  });
});
