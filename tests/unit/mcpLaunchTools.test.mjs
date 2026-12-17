import { describe, it, expect, vi, beforeEach } from "vitest";

// A small action registry stands in for the real one (which imports the DB).
const fakeModule = (summary) => ({
  validate: (p) => (p.discussionId || p.eventId || p.message ? [] : ["missing id"]),
  describe: () => summary,
  preview: () => ({ summary, sideEffects: [`${summary} side effect`] }),
});
const MODULES = {
  broadcast: fakeModule("Broadcast"),
  event_publish: fakeModule("Publish event"),
  forum_set_flags: fakeModule("Set flags"),
  forum_move: fakeModule("Move thread"),
};
vi.mock("../../lib/scheduler/actions/index.mjs", () => ({
  ACTION_TYPES: Object.keys(MODULES),
  getActionModule: (t) => MODULES[t] || null,
  validateAction: (t, p) => (MODULES[t] ? MODULES[t].validate(p) : [`Unknown action type "${t}".`]),
}));

const jobs = {};
const updateJob = vi.fn(async (id, input) => { jobs[id] = { ...jobs[id], ...input, id }; });
const createJob = vi.fn(async () => 70);
vi.mock("../../services/schedulerJobService.mjs", () => ({
  createJob,
  updateJob,
  getJob: vi.fn(async (id) => (jobs[id] ? structuredClone(jobs[id]) : null)),
  listJobs: vi.fn(),
  setJobEnabled: vi.fn(),
  listRuns: vi.fn(),
}));
vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));
vi.mock("../../controllers/discordPunishmentController.js", () => ({ hasActiveWebBan: async () => false }));
vi.mock("../../controllers/forumController.js", () => ({
  getDiscussionWithCategory: vi.fn(async (id) => (id === 39 ? { discussion: { discussionId: 39, title: "Ornaments" }, category: { name: "Events" } } : null)),
  getCategoryById: vi.fn(async (id) => (id === 3 ? { categoryId: 3, name: "Competitions" } : null)),
  getCategoryBySlug: vi.fn(async (slug) => (slug === "competitions" ? { categoryId: 3, name: "Competitions" } : null)),
  getAllCategoriesForAdmin: vi.fn(async () => ({ tree: [] })),
}));
vi.mock("../../services/eventService.js", () => ({
  getEvents: vi.fn(),
  getEventById: vi.fn(async () => ({ eventId: 218, title: "Ornament Competition", status: "draft", startAt: "2026-12-20T09:00:00Z" })),
}));
vi.mock("../../services/eventTemplateService.js", () => ({ getTemplates: vi.fn(), getDefaultAnnouncements: vi.fn() }));

const { schedulerTools } = await import("../../lib/mcp/tools/scheduler.mjs");
const { forumTools } = await import("../../lib/mcp/tools/forums.mjs");
const { eventTools } = await import("../../lib/mcp/tools/events.mjs");
const tool = (list, name) => list.find((t) => t.name === name);

const launchJob = () => ({
  id: 56,
  title: "Launch announcement",
  enabled: true,
  scheduleType: "once",
  runAt: "2026-12-01T21:00:00.000Z",
  timezone: "Australia/Sydney",
  nextRunAt: "2026-12-01T21:00:00.000Z",
  actions: [{ actionType: "broadcast", payload: { message: "Launch!" }, continueOnError: false }],
});
const SCHED = "zander.web.scheduler";
const staff = (...extra) => ({ user: { userId: 5, permissions: [SCHED, ...extra] } });

beforeEach(() => {
  vi.clearAllMocks();
  jobs[56] = launchJob();
});

describe("scheduler_preview_job", () => {
  it("lists each step with its side effects and flags what the caller cannot schedule", async () => {
    jobs[56].actions.push({ actionType: "event_publish", payload: { eventId: 218 } });
    const out = await tool(schedulerTools, "scheduler_preview_job").handler({ id: 56 }, staff());
    expect(out.steps.map((s) => s.summary)).toEqual(["Broadcast", "Publish event"]);
    expect(out.steps[1].sideEffects).toEqual(["Publish event side effect"]);
    expect(out.permissionErrors).toHaveLength(1);
    expect(out.nextRunAt).toBe("2026-12-01T21:00:00.000Z");
  });

  it("checks an unsaved set of actions and reports invalid ones", async () => {
    const out = await tool(schedulerTools, "scheduler_preview_job").handler(
      { actions: [{ actionType: "forum_move", payload: {} }, { actionType: "nope", payload: {} }] },
      staff("zander.forums.moderate")
    );
    expect(out.steps[0].errors).toEqual(["missing id"]);
    expect(out.steps[1].errors[0]).toMatch(/Unknown action type/);
  });
});

describe("scheduler_add_actions / scheduler_remove_action", () => {
  it("appends or inserts actions, keeping the rest of the job", async () => {
    const add = tool(schedulerTools, "scheduler_add_actions");
    await add.handler({ id: 56, actions: [{ actionType: "forum_set_flags", payload: { discussionId: 39, archived: false } }] }, staff("zander.forums.moderate"));
    const [id, input, , lead] = updateJob.mock.calls[0];
    expect(id).toBe(56);
    expect(lead).toEqual({ minLeadMinutes: 15 });
    expect(input).toMatchObject({ title: "Launch announcement", scheduleType: "once", runAt: "2026-12-01T21:00:00.000Z", enabled: true });
    expect(input.actions.map((a) => a.actionType)).toEqual(["broadcast", "forum_set_flags"]);

    await add.handler({ id: 56, position: 1, actions: [{ actionType: "broadcast", payload: { message: "first" } }] }, staff("zander.forums.moderate"));
    expect(updateJob.mock.calls[1][1].actions.map((a) => a.payload.message ?? a.actionType)).toEqual(["first", "Launch!", "forum_set_flags"]);
  });

  it("refuses actions the caller could not carry out by hand", async () => {
    await expect(
      tool(schedulerTools, "scheduler_add_actions").handler({ id: 56, actions: [{ actionType: "event_publish", payload: { eventId: 218 } }] }, staff())
    ).rejects.toThrow(/zander\.web\.events\.review/);
    expect(updateJob).not.toHaveBeenCalled();
  });

  it("removes a step but never the last one", async () => {
    const remove = tool(schedulerTools, "scheduler_remove_action");
    await expect(remove.handler({ id: 56, step: 1 }, staff())).rejects.toThrow(/at least one action/);
    jobs[56].actions.push({ actionType: "broadcast", payload: { message: "second" } });
    await expect(remove.handler({ id: 56, step: 5 }, staff())).rejects.toThrow(/only 2/);
    const out = await remove.handler({ id: 56, step: 1 }, staff());
    expect(updateJob.mock.calls[0][1].actions).toEqual([{ actionType: "broadcast", payload: { message: "second" }, continueOnError: undefined }]);
    expect(out.message).toMatch(/Removed step 1/);
  });
});

describe("forums_schedule_change", () => {
  const change = tool(forumTools, "forums_schedule_change");

  it("creates a one-off job that unarchives, unlocks and moves the thread", async () => {
    const out = await change.handler(
      { discussionId: 39, at: "2026-12-02T08:00:00+11:00", archived: false, locked: false, category: "competitions" },
      staff("zander.forums.moderate")
    );
    const [input, createdBy, lead] = createJob.mock.calls[0];
    expect(createdBy).toBe(5);
    expect(lead).toEqual({ minLeadMinutes: 15 });
    expect(input).toMatchObject({ scheduleType: "once", runAt: "2026-12-01T21:00:00.000Z", enabled: true });
    expect(input.actions).toEqual([
      { actionType: "forum_set_flags", payload: { discussionId: 39, locked: false, archived: false } },
      { actionType: "forum_move", payload: { discussionId: 39, categoryId: 3 } },
    ]);
    expect(out.jobId).toBe(70);
  });

  it("can add the steps to an existing launch job instead", async () => {
    const out = await change.handler({ discussionId: 39, archived: false, locked: false, addToJobId: 56 }, staff("zander.forums.moderate"));
    expect(createJob).not.toHaveBeenCalled();
    expect(updateJob.mock.calls[0][1].actions.map((a) => a.actionType)).toEqual(["broadcast", "forum_set_flags"]);
    expect(out.jobId).toBe(56);
  });

  it("needs the node for each flag, something to change, and a time", async () => {
    await expect(change.handler({ discussionId: 39, at: "2026-12-02T08:00:00+11:00", archived: false }, staff("zander.forums.discussion.lock"))).rejects.toThrow(/archive/);
    await expect(change.handler({ discussionId: 39, at: "2026-12-02T08:00:00+11:00" }, staff("zander.forums.moderate"))).rejects.toThrow(/at least one/);
    await expect(change.handler({ discussionId: 39, locked: false }, staff("zander.forums.moderate"))).rejects.toThrow(/Pass at/);
    await expect(change.handler({ discussionId: 1, locked: false, at: "2026-12-02T08:00:00+11:00" }, staff("zander.forums.moderate"))).rejects.toThrow(/not found/);
  });
});

describe("events_schedule_publish addToJobId", () => {
  it("adds the publish step to an existing job", async () => {
    const out = await tool(eventTools, "events_schedule_publish").handler(
      { eventId: 218, suppressDiscordMessage: true, addToJobId: 56 },
      staff("zander.web.events.review")
    );
    expect(createJob).not.toHaveBeenCalled();
    expect(updateJob.mock.calls[0][1].actions[1]).toEqual({ actionType: "event_publish", payload: { eventId: 218, suppressDiscordMessage: true } });
    expect(out.jobId).toBe(56);
  });

  it("refuses a job that runs after the event starts", async () => {
    jobs[56].nextRunAt = "2026-12-21T00:00:00.000Z";
    await expect(
      tool(eventTools, "events_schedule_publish").handler({ eventId: 218, addToJobId: 56 }, staff("zander.web.events.review"))
    ).rejects.toThrow(/not before the event starts/);
  });
});
