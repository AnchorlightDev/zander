/**
 * forum_set_flags action: lock, pin or archive a forum discussion (or undo it).
 * payload: { discussionId, locked?, pinned?, archived? }
 *
 * For timed launches ("unarchive and unlock the post at 9 AM") and closings
 * ("lock the thread when entries close"). Only the flags given change.
 * Scheduling it needs the same forum nodes as setting the flag by hand (see
 * actionPermissions.mjs).
 */
import { prisma } from "../../../controllers/databaseController.js";
import { setDiscussionFlags } from "../../../controllers/forumController.js";
import { flagActions, FLAG_ACTION_LABELS, logForumEvent } from "../../forums/forumLog.mjs";

export const FLAGS = { locked: "isLocked", pinned: "isSticky", archived: "isArchived" };

export function validate(payload = {}) {
  const errors = [];
  const id = Number(payload.discussionId);
  if (!Number.isInteger(id) || id <= 0) errors.push("forum_set_flags: a valid discussionId is required.");
  const given = Object.keys(FLAGS).filter((k) => payload[k] !== undefined && payload[k] !== null && payload[k] !== "");
  if (!given.length) errors.push("forum_set_flags: set at least one of locked, pinned or archived.");
  for (const k of given) {
    if (typeof payload[k] !== "boolean") errors.push(`forum_set_flags: ${k} must be true or false.`);
  }
  return errors;
}

function changes(payload) {
  return Object.keys(FLAGS)
    .filter((k) => typeof payload[k] === "boolean")
    .map((k) => (payload[k] ? k : `un${k}`));
}

export function describe(payload = {}) {
  return `Forum thread #${payload.discussionId}: ${changes(payload).join(", ") || "no change"}`;
}

export function preview(payload = {}) {
  return { summary: describe(payload), sideEffects: [`Sets ${changes(payload).join(", ")} on the thread.`] };
}

export async function run(payload = {}, ctx = {}) {
  const id = Number(payload.discussionId);
  const row = await prisma.forumDiscussions.findUnique({
    where: { discussionId: id },
    select: { discussionId: true, slug: true, title: true, isLocked: true, isSticky: true, isArchived: true },
  });
  if (!row) return { status: "failed", message: `Forum thread #${id} was not found.` };
  const flags = {};
  for (const [k, column] of Object.entries(FLAGS)) {
    if (typeof payload[k] === "boolean") flags[column] = payload[k];
  }
  await setDiscussionFlags(id, flags);
  // Log only the flags that actually changed, one entry each, as the website does.
  const changed = Object.fromEntries(Object.entries(flags).filter(([k, v]) => Boolean(row[k]) !== v));
  const actor = ctx.job?.id ? `Scheduler (job ${ctx.job.id})` : "Scheduler";
  for (const action of flagActions(changed)) {
    logForumEvent({ action, title: FLAG_ACTION_LABELS[action], discussion: row, actor });
  }
  return { status: "succeeded", message: `Forum thread #${id}: ${changes(payload).join(", ")}`, refs: { discussionId: id } };
}
