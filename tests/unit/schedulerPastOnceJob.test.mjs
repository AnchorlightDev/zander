import { describe, it, expect, vi, beforeEach } from "vitest";

let job = null;
const update = vi.fn(async ({ data }) => { Object.assign(job, data); return job; });

vi.mock("../../controllers/databaseController.js", () => ({
  default: {},
  prisma: { scheduled_jobs: { findUnique: async () => job, update } },
  withDeadlockRetry: async (fn) => fn(),
}));
vi.mock("../../lib/scheduler/actions/index.mjs", () => ({ validateAction: () => [], getActionModule: () => null }));
vi.mock("../../lib/scheduler/placeholders.mjs", () => ({ validateActionPlaceholders: () => [] }));

const { validateJob, setJobEnabled } = await import("../../services/schedulerJobService.mjs");

const actions = [{ actionType: "command", payload: {} }];
const past = () => new Date(Date.now() - 60000).toISOString();
const future = () => new Date(Date.now() + 3600000).toISOString();

beforeEach(() => vi.clearAllMocks());

describe("one-off jobs with a run time in the past", () => {
  it("are refused when saved as enabled", () => {
    const errors = validateJob({ title: "Launch", scheduleType: "once", runAt: past(), actions });
    expect(errors.join(" ")).toMatch(/past/i);
  });

  it("can still be saved disabled, and future ones are fine", () => {
    expect(validateJob({ title: "Launch", scheduleType: "once", runAt: past(), enabled: false, actions })).toEqual([]);
    expect(validateJob({ title: "Launch", scheduleType: "once", runAt: future(), actions })).toEqual([]);
  });

  it("cannot be switched back on once the run time has gone", async () => {
    job = { id: 3, scheduleType: "once", runAt: new Date(Date.now() - 60000), enabled: false, nextRunAt: null };
    await expect(setJobEnabled(3, true)).rejects.toThrow(/no upcoming run/i);
    expect(job.enabled).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it("can be switched on while the run time is still ahead, and off at any time", async () => {
    const runAt = new Date(Date.now() + 3600000);
    job = { id: 3, scheduleType: "once", runAt, enabled: false, nextRunAt: null };
    await setJobEnabled(3, true);
    expect(job.enabled).toBe(true);
    expect(job.nextRunAt).toEqual(runAt);
    job = { id: 3, scheduleType: "once", runAt: new Date(Date.now() - 60000), enabled: true, nextRunAt: null };
    await setJobEnabled(3, false);
    expect(job.enabled).toBe(false);
  });
});
