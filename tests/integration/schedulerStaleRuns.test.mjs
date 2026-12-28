import { describe, it, expect, vi, beforeEach } from "vitest";

let jobs = [];
let runs = [];

const matches = (row, where = {}) =>
  Object.entries(where).every(([k, v]) => {
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if (v.lt !== undefined) return row[k] && new Date(row[k]) < v.lt;
      if (v.notIn !== undefined) return !v.notIn.includes(row[k]);
      if (v.in !== undefined) return v.in.includes(row[k]);
      return true;
    }
    return row[k] === v;
  });

const prisma = {
  scheduled_jobs: {
    findMany: async () => [],
    findUnique: async ({ where }) => jobs.find((j) => j.id === where.id) || null,
  },
  scheduled_job_actions: { findMany: async () => [] },
  scheduled_job_runs: {
    findMany: async ({ where }) => runs.filter((r) => matches(r, where)).map((r) => ({ ...r, job: jobs.find((j) => j.id === r.jobId) })),
    update: async ({ where, data }) => { const r = runs.find((x) => x.id === where.id); Object.assign(r, data); return r; },
    updateMany: async ({ where, data }) => {
      const hit = runs.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
  },
  $transaction: async (cb) => cb(prisma),
};

vi.mock("../../controllers/databaseController.js", () => ({ default: { query: vi.fn() }, prisma, withDeadlockRetry: async (fn) => fn() }));
vi.mock("../../lib/scheduler/actions/index.mjs", () => ({ getActionModule: () => null }));

const { tick } = await import("../../services/schedulerRunner.mjs");

const CONFIG = { scheduler: { webhookUrl: "https://webhook.example/x" } };
const NOW = new Date("2026-06-15T12:00:00Z");

beforeEach(() => {
  jobs = [{ id: 1, title: "Launch" }];
  runs = [];
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
});

describe("runs cut off by a restart", () => {
  it("are marked failed and reported on the next tick", async () => {
    runs.push({ id: 1, jobId: 1, status: "running", startedAt: new Date("2026-06-15T09:00:00Z"), dueAt: new Date("2026-06-15T09:00:00Z"), finishedAt: null, results: null });
    await tick({ now: NOW, client: null, config: CONFIG });
    expect(runs[0].status).toBe("failed");
    expect(runs[0].finishedAt).toEqual(NOW);
    expect(JSON.stringify(runs[0].results)).toMatch(/restart/i);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body).content).toContain("Launch");
  });

  it("leaves a run that only just started, and finished runs, alone", async () => {
    runs.push({ id: 1, jobId: 1, status: "running", startedAt: new Date("2026-06-15T11:59:30Z"), finishedAt: null, results: null });
    runs.push({ id: 2, jobId: 1, status: "succeeded", startedAt: new Date("2026-06-15T09:00:00Z"), finishedAt: new Date("2026-06-15T09:00:05Z"), results: [] });
    await tick({ now: NOW, client: null, config: CONFIG });
    expect(runs[0].status).toBe("running");
    expect(runs[1].status).toBe("succeeded");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports an interrupted run only once", async () => {
    runs.push({ id: 1, jobId: 1, status: "running", startedAt: new Date("2026-06-15T09:00:00Z"), dueAt: new Date("2026-06-15T09:00:00Z"), finishedAt: null, results: null });
    await tick({ now: NOW, client: null, config: CONFIG });
    await tick({ now: new Date(NOW.getTime() + 60000), client: null, config: CONFIG });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
