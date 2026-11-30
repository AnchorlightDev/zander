/**
 * services/eventPublishService.js
 *
 * Publishing an event and running its on-publish actions (Discord message,
 * Discord scheduled event, website page), shared by the events API and the
 * scheduler's event_publish action so a scheduled launch behaves exactly like
 * a reviewer pressing Publish.
 */
import { createRequire } from "module";
import { approveEvent, getEventById, publishEvent, submitForReview } from "./eventService.js";
import { runDiscordActionsForEvent } from "./eventDiscordService.js";

const require = createRequire(import.meta.url);
const config = require("../lib/config/config.cjs");

/** Where on-publish Discord actions post, from site settings (read at use time). */
export function discordConfig() {
  return {
    channelId: config?.events?.discordChannelId || null,
    guildId: config?.discord?.guildId || config?.events?.discordGuildId || null,
    siteBaseUrl: config?.siteConfiguration?.siteUrl || process.env.siteAddress || "",
  };
}

/**
 * Run an event's on-publish actions. With suppressDiscordMessage the Discord
 * announcement message is skipped (the scheduled event and website page still
 * run), for launches where a separate scheduled announcement covers it.
 */
export async function runPublishSideEffects(eventId, { suppressDiscordMessage = false } = {}) {
  const event = await getEventById(eventId);
  if (!event) return;
  await runDiscordActionsForEvent(event, "on_publish", discordConfig(), {
    skipActionTypes: suppressDiscordMessage ? ["discord_message"] : [],
  });
}

/** Statuses a scheduled publish refuses, with the reason given. */
const REFUSED = {
  published: "is already published",
  cancelled: "has been cancelled",
  archived: "is archived",
};

/**
 * Publish an event on behalf of a reviewer (the scheduler, or a reviewer's
 * tool). Takes it through the normal review steps it still needs:
 *   draft / rejected -> submitted -> approved (approval publishes)
 *   pending_review   -> approved (approval publishes)
 *   approved         -> published
 * Then runs the on-publish actions and waits for them.
 *
 * @throws Error with a readable message when the event cannot be published
 */
export async function publishEventNow(eventId, { actorId = null, actorName = "Scheduler", suppressDiscordMessage = false } = {}) {
  const event = await getEventById(eventId);
  if (!event) throw new Error(`Event #${eventId} was not found.`);
  if (REFUSED[event.status]) throw new Error(`Event #${eventId} ${REFUSED[event.status]}.`);

  if (event.status === "draft" || event.status === "rejected") {
    await submitForReview(eventId, actorId, actorName);
    await approveEvent(eventId, actorId, actorName);
  } else if (event.status === "pending_review") {
    await approveEvent(eventId, actorId, actorName);
  } else if (event.status === "approved") {
    await publishEvent(eventId, actorId, actorName);
  } else {
    throw new Error(`Event #${eventId} cannot be published from status '${event.status}'.`);
  }

  await runPublishSideEffects(eventId, { suppressDiscordMessage });
  return getEventById(eventId);
}
