/**
 * lib/mcp/tools/scheduler.mjs
 *
 * Scheduler tools, behind zander.web.scheduler. They call the job service
 * (services/schedulerJobService.mjs) in-process. There is deliberately NO
 * "run now" tool: running a job fires real side effects (server commands,
 * broadcasts, Discord posts) immediately, so that stays a human action in the
 * dashboard behind a confirm dialog, not something an assistant can trigger.
 * For the same reason, a job saved or enabled here must not be due for at
 * least MCP_MIN_LEAD_MINUTES, so "schedule it a minute out" is not a run-now.
 */
import { ToolError } from "../protocol.mjs";
import { compact, requireAny } from "./helpers.mjs";
import { generateLog } from "../../../api/common.js";
import { ACTION_TYPES, getActionModule, validateAction } from "../../scheduler/actions/index.mjs";
import { actionPermissionErrors } from "../../scheduler/actionPermissions.mjs";
import {
  createJob,
  updateJob,
  getJob,
  listJobs,
  setJobEnabled,
  listRuns,
} from "../../../services/schedulerJobService.mjs";

const NODE = ["zander.web.scheduler"];
const MCP_MIN_LEAD_MINUTES = 15;
const LEAD = { minLeadMinutes: MCP_MIN_LEAD_MINUTES };

const ACTION_SCHEMA = {
  type: "object",
  properties: {
    actionType: { type: "string", enum: ACTION_TYPES },
    payload: {
      type: "object",
      description:
        "The action's fields. Among others: event_publish { eventId, suppressDiscordMessage? } (approves if needed, " +
        "publishes and runs the event's on-publish actions; needs zander.web.events.review); forum_publish " +
        "{ discussionId }; forum_set_flags { discussionId, locked?, pinned?, archived? }; forum_move " +
        "{ discussionId, categoryId }; scheduler_set_enabled { jobId, enabled }; broadcast { message }; " +
        "discord_message { channelId, embedTitle, embedDescription, embedColor? }.",
    },
    continueOnError: { type: "boolean", description: "Continue the run if this action fails (default false)." },
  },
  required: ["actionType", "payload"],
};

const JOB_FIELDS = {
  title: { type: "string" },
  description: { type: "string" },
  enabled: { type: "boolean" },
  scheduleType: { type: "string", enum: ["once", "recurring"] },
  runAt: { type: "string", description: "once: ISO 8601 UTC run time." },
  frequency: { type: "string", enum: ["daily", "weekly", "monthly"] },
  recurInterval: { type: "integer", minimum: 1 },
  byWeekday: { type: "string", description: "weekly: ISO weekdays 1=Mon..7=Sun, comma separated, e.g. '1,3,5'." },
  byMonthDay: { type: "integer", minimum: 1, maximum: 31 },
  timeOfDay: { type: "string", description: "recurring: HH:MM in the job timezone." },
  timezone: { type: "string", description: "IANA timezone (default Australia/Sydney)." },
  untilDate: { type: "string", description: "recurring: ISO 8601 cutoff (optional)." },
  runNumberStart: { type: "integer", minimum: 1, description: "Starting value for {runNumber} (default 1)." },
  actions: { type: "array", items: ACTION_SCHEMA },
};

/**
 * Refuse actions this person could not carry out by hand (publishing an
 * event, moderating a thread); see lib/scheduler/actionPermissions.mjs.
 */
async function requireActionPermissions(actions, ctx) {
  const errors = await actionPermissionErrors(actions || [], ctx.user?.permissions || [], { loadJob: getJob });
  if (errors.length) throw new ToolError(errors.join(" "));
}

function jobView(job) {
  return compact({
    id: job.id,
    title: job.title,
    description: job.description || undefined,
    enabled: job.enabled,
    scheduleType: job.scheduleType,
    runAt: job.runAt ? new Date(job.runAt).toISOString() : undefined,
    frequency: job.frequency || undefined,
    recurInterval: job.recurInterval,
    byWeekday: job.byWeekday || undefined,
    byMonthDay: job.byMonthDay || undefined,
    timeOfDay: job.timeOfDay || undefined,
    timezone: job.timezone,
    untilDate: job.untilDate ? new Date(job.untilDate).toISOString() : undefined,
    runNumberStart: job.runNumberStart,
    nextRunAt: job.nextRunAt ? new Date(job.nextRunAt).toISOString() : undefined,
    actions: (job.actions || []).map((a) => ({ actionType: a.actionType, payload: a.payload, continueOnError: a.continueOnError })),
    lastRun: job.lastRun ? { status: job.lastRun.status, dueAt: new Date(job.lastRun.dueAt).toISOString() } : undefined,
  });
}

function asToolError(error) {
  if (error?.errors) return new ToolError(error.errors.join(" "));
  return error instanceof ToolError ? error : new ToolError(error?.message || String(error));
}

/** A job's editable fields, ready to send back to updateJob with new actions. */
function jobInput(job, actions) {
  const view = jobView(job);
  delete view.id;
  delete view.nextRunAt;
  delete view.lastRun;
  return { ...view, actions };
}

/** What each action would do, with its validation errors, without running anything. */
export function previewActions(actions) {
  return (actions || []).map((a, i) => {
    const mod = getActionModule(a.actionType);
    if (!mod) return { step: i + 1, actionType: a.actionType, errors: [`Unknown action type "${a.actionType}".`] };
    const payload = a.payload || {};
    const errors = validateAction(a.actionType, payload);
    const preview = errors.length ? null : mod.preview(payload);
    return compact({
      step: i + 1,
      actionType: a.actionType,
      summary: preview?.summary || mod.describe(payload),
      sideEffects: preview?.sideEffects?.length ? preview.sideEffects : undefined,
      continueOnError: a.continueOnError ? true : undefined,
      errors: errors.length ? errors : undefined,
    });
  });
}

async function saveActions(job, actions, ctx, logText) {
  await requireActionPermissions(actions, ctx);
  try {
    await updateJob(job.id, jobInput(job, actions), ctx.user.userId, LEAD);
  } catch (e) {
    throw asToolError(e);
  }
  await generateLog(ctx.user.userId, "SUCCESS", "SCHEDULER", `${logText} (MCP)`).catch(() => {});
  return jobView(await getJob(job.id));
}

export const schedulerTools = [
  {
    name: "scheduler_list_jobs",
    title: "List scheduled jobs",
    permission: NODE,
    description: "List scheduled jobs with their actions, next run and last run status.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, _ctx) {
      return (await listJobs()).map(jobView);
    },
  },
  {
    name: "scheduler_get_job",
    title: "Get a scheduled job",
    permission: NODE,
    description: "Fetch one scheduled job by id, with its ordered actions.",
    inputSchema: { type: "object", properties: { id: { type: "integer", minimum: 1 } }, required: ["id"] },
    annotations: { readOnlyHint: true },
    async handler({ id }, _ctx) {
      const job = await getJob(id);
      if (!job) throw new ToolError(`Job ${id} not found.`);
      return jobView(job);
    },
  },
  {
    name: "scheduler_create_job",
    title: "Create a scheduled job",
    permission: NODE,
    description: `Create a scheduled job. A recurring job needs a frequency and time; a once job needs runAt. Add at least one action. An enabled job's first run must be at least ${MCP_MIN_LEAD_MINUTES} minutes away.`,
    inputSchema: { type: "object", properties: JOB_FIELDS, required: ["title", "scheduleType", "actions"] },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler(args, ctx) {
      await requireActionPermissions(args.actions, ctx);
      try {
        const id = await createJob(args, ctx.user.userId, LEAD);
        await generateLog(ctx.user.userId, "SUCCESS", "SCHEDULER", `Created job ${id} (MCP)`).catch(() => {});
        return { message: "Job created.", job: jobView(await getJob(id)) };
      } catch (e) {
        throw asToolError(e);
      }
    },
  },
  {
    name: "scheduler_update_job",
    title: "Update a scheduled job",
    permission: NODE,
    description: `Replace a scheduled job's fields and actions (the actions you pass become the full set). An enabled job's next run must be at least ${MCP_MIN_LEAD_MINUTES} minutes away.`,
    inputSchema: { type: "object", properties: { id: { type: "integer", minimum: 1 }, ...JOB_FIELDS }, required: ["id", "title", "scheduleType", "actions"] },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler(args, ctx) {
      const existing = await getJob(args.id);
      if (!existing) throw new ToolError(`Job ${args.id} not found.`);
      await requireActionPermissions(args.actions, ctx);
      try {
        await updateJob(args.id, args, ctx.user.userId, LEAD);
        await generateLog(ctx.user.userId, "SUCCESS", "SCHEDULER", `Edited job ${args.id} (MCP)`).catch(() => {});
        return { message: "Job updated.", job: jobView(await getJob(args.id)) };
      } catch (e) {
        throw asToolError(e);
      }
    },
  },
  {
    name: "scheduler_set_enabled",
    title: "Enable or disable a job",
    permission: NODE,
    description: `Enable or disable a scheduled job. Enabling recomputes its next run, which must be at least ${MCP_MIN_LEAD_MINUTES} minutes away.`,
    inputSchema: { type: "object", properties: { id: { type: "integer", minimum: 1 }, enabled: { type: "boolean" } }, required: ["id", "enabled"] },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ id, enabled }, ctx) {
      const job = await getJob(id);
      if (!job) throw new ToolError(`Job ${id} not found.`);
      if (enabled) await requireActionPermissions(job.actions, ctx);
      try {
        await setJobEnabled(id, enabled, LEAD);
      } catch (e) {
        throw asToolError(e);
      }
      await generateLog(ctx.user.userId, "SUCCESS", "SCHEDULER", `${enabled ? "Enabled" : "Disabled"} job ${id} (MCP)`).catch(() => {});
      return { message: `Job ${enabled ? "enabled" : "disabled"}.` };
    },
  },
  {
    name: "scheduler_preview_job",
    title: "Preview a job's actions",
    permission: NODE,
    description:
      "Show, step by step, what a job will do when it runs, without running it: each action's summary, side effects " +
      "and any validation errors, plus anything you lack permission to schedule. Pass id for a saved job, or actions " +
      "to check a set before saving it. Use this to confirm a launch before it is due.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer", minimum: 1 }, actions: { type: "array", items: ACTION_SCHEMA } },
    },
    annotations: { readOnlyHint: true },
    async handler({ id, actions }, ctx) {
      let job = null;
      if (id) {
        job = await getJob(id);
        if (!job) throw new ToolError(`Job ${id} not found.`);
      } else if (!actions?.length) {
        throw new ToolError("Pass a job id or a list of actions.");
      }
      const list = actions?.length ? actions : job.actions || [];
      const permissionErrors = await actionPermissionErrors(list, ctx.user?.permissions || [], { loadJob: getJob });
      return compact({
        jobId: job?.id,
        title: job?.title,
        enabled: job ? job.enabled : undefined,
        nextRunAt: job?.nextRunAt ? new Date(job.nextRunAt).toISOString() : undefined,
        steps: previewActions(list),
        permissionErrors: permissionErrors.length ? permissionErrors : undefined,
      });
    },
  },
  {
    name: "scheduler_add_actions",
    title: "Add actions to a job",
    permission: NODE,
    description:
      "Add one or more actions to an existing job without resending the whole job. They go at the end, or at " +
      "position (1-based) if given. Everything else about the job stays the same. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer", minimum: 1 },
        actions: { type: "array", items: ACTION_SCHEMA, minItems: 1 },
        position: { type: "integer", minimum: 1, description: "Insert before this step (default: append)." },
      },
      required: ["id", "actions"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async handler({ id, actions, position }, ctx) {
      // Other tools call this handler directly (events_schedule_publish and
      // forums_schedule_change with addToJobId), so it cannot rely on the
      // tool list having been filtered by permission.
      requireAny(ctx.user, NODE, "change scheduler jobs");
      const job = await getJob(id);
      if (!job) throw new ToolError(`Job ${id} not found.`);
      if (!actions?.length) throw new ToolError("Pass at least one action.");
      const current = (job.actions || []).map((a) => ({ actionType: a.actionType, payload: a.payload, continueOnError: a.continueOnError }));
      const at = position ? Math.min(position - 1, current.length) : current.length;
      const next = [...current.slice(0, at), ...actions, ...current.slice(at)];
      const saved = await saveActions(job, next, ctx, `Added ${actions.length} action(s) to job ${id}`);
      return { message: `Added ${actions.length} action(s) to job ${id}.`, steps: previewActions(saved.actions), job: saved };
    },
  },
  {
    name: "scheduler_remove_action",
    title: "Remove an action from a job",
    permission: NODE,
    description: "Remove one action from a job by its step number (1-based, as scheduler_get_job lists them). A job must keep at least one action.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer", minimum: 1 }, step: { type: "integer", minimum: 1 } },
      required: ["id", "step"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ id, step }, ctx) {
      const job = await getJob(id);
      if (!job) throw new ToolError(`Job ${id} not found.`);
      const current = (job.actions || []).map((a) => ({ actionType: a.actionType, payload: a.payload, continueOnError: a.continueOnError }));
      if (step > current.length) throw new ToolError(`Job ${id} has only ${current.length} action(s).`);
      if (current.length === 1) throw new ToolError("A job needs at least one action. Disable or edit the job instead.");
      const [removed] = current.splice(step - 1, 1);
      const saved = await saveActions(job, current, ctx, `Removed step ${step} (${removed.actionType}) from job ${id}`);
      return { message: `Removed step ${step} (${removed.actionType}) from job ${id}.`, steps: previewActions(saved.actions), job: saved };
    },
  },
  {
    name: "scheduler_list_runs",
    title: "List job runs",
    permission: NODE,
    description: "List recent runs, optionally for one job, with per-action results.",
    inputSchema: { type: "object", properties: { jobId: { type: "integer", minimum: 1 }, limit: { type: "integer", minimum: 1, maximum: 200 } } },
    annotations: { readOnlyHint: true },
    async handler({ jobId, limit }, _ctx) {
      const runs = await listRuns({ jobId, limit });
      return runs.map((r) => compact({
        id: r.id,
        jobId: r.jobId,
        dueAt: new Date(r.dueAt).toISOString(),
        status: r.status,
        trigger: r.triggerType,
        runNumber: r.runNumber == null ? undefined : r.runNumber,
        results: r.results || undefined,
      }));
    },
  },
];
