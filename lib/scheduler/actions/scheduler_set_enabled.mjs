/**
 * scheduler_set_enabled action: switch another scheduled job on or off.
 * payload: { jobId, enabled }
 *
 * Lets one launch job turn on its follow-ups (reminders, a closing job) at the
 * moment the launch happens. A job cannot target itself.
 *
 * Saving it needs every permission the target job's actions need (see
 * actionPermissions.mjs), so it cannot be used to arm an action its author
 * could not have scheduled directly.
 */
// Imported when the action runs: the job service imports the action registry,
// which imports this module, so a top-level import would be circular.
const jobService = () => import("../../../services/schedulerJobService.mjs");

export function validate(payload = {}) {
  const errors = [];
  const id = Number(payload.jobId);
  if (!Number.isInteger(id) || id <= 0) errors.push("scheduler_set_enabled: a valid jobId is required.");
  if (typeof payload.enabled !== "boolean") errors.push("scheduler_set_enabled: enabled must be true or false.");
  return errors;
}

export function describe(payload = {}) {
  return `${payload.enabled ? "Enable" : "Disable"} scheduled job #${payload.jobId}`;
}

export function preview(payload = {}) {
  return {
    summary: describe(payload),
    sideEffects: [payload.enabled
      ? "Turns the job on; its next run is worked out from its own schedule."
      : "Turns the job off; it will not run until enabled again."],
  };
}

export async function run(payload = {}, ctx = {}) {
  const id = Number(payload.jobId);
  if (ctx?.job?.id && Number(ctx.job.id) === id) {
    return { status: "failed", message: "A job cannot enable or disable itself." };
  }
  const { getJob, setJobEnabled } = await jobService();
  const target = await getJob(id);
  if (!target) return { status: "failed", message: `Scheduled job #${id} was not found.` };
  try {
    await setJobEnabled(id, payload.enabled);
  } catch (error) {
    return { status: "failed", message: error?.errors?.join(" ") || error?.message || String(error) };
  }
  return {
    status: "succeeded",
    message: `${payload.enabled ? "Enabled" : "Disabled"} scheduled job #${id} "${target.title}"`,
    refs: { jobId: id },
  };
}
