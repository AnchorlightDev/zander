/**
 * event_publish action: publish an event at a set time.
 * payload: { eventId, suppressDiscordMessage? }
 *
 * Takes the event through whatever review steps it still needs and publishes
 * it, then runs its on-publish actions (Discord message, Discord scheduled
 * event, website page), exactly as a reviewer pressing Publish would. With
 * suppressDiscordMessage the Discord announcement is skipped, for launches
 * where a separate scheduled announcement already covers it.
 *
 * Scheduling it needs zander.web.events.review (see actionPermissions.mjs),
 * because publishing is a reviewer's decision.
 */
import { publishEventNow } from "../../../services/eventPublishService.js";

export function validate(payload = {}) {
  const errors = [];
  const id = Number(payload.eventId);
  if (!Number.isInteger(id) || id <= 0) errors.push("event_publish: a valid eventId is required.");
  if (payload.suppressDiscordMessage !== undefined && typeof payload.suppressDiscordMessage !== "boolean") {
    errors.push("event_publish: suppressDiscordMessage must be true or false.");
  }
  return errors;
}

export function describe(payload = {}) {
  return `Publish event #${payload.eventId}${payload.suppressDiscordMessage ? " (no Discord message)" : ""}`;
}

export function preview(payload = {}) {
  return {
    summary: describe(payload),
    sideEffects: [
      "Approves the event if it still needs it, then publishes it on /events.",
      payload.suppressDiscordMessage
        ? "Runs its on-publish actions except the Discord announcement message."
        : "Runs its on-publish actions: Discord announcement, Discord scheduled event, website page.",
      "Fails if the event is already published, cancelled, archived, or has already started.",
    ],
  };
}

export async function run(payload = {}, ctx = {}) {
  const id = Number(payload.eventId);
  try {
    const event = await publishEventNow(id, {
      actorId: null,
      actorName: ctx?.job?.id ? `Scheduler (job ${ctx.job.id})` : "Scheduler",
      suppressDiscordMessage: payload.suppressDiscordMessage === true,
    });
    return { status: "succeeded", message: `Published event #${id} "${event?.title ?? ""}"`.trim(), refs: { eventId: id } };
  } catch (error) {
    return { status: "failed", message: error?.message || String(error) };
  }
}
