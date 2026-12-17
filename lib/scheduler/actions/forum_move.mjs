/**
 * forum_move action: move a forum discussion to another category.
 * payload: { discussionId, categoryId }
 *
 * For a post drafted in a staff category and moved to a public one at launch.
 * Scheduling it needs zander.forums.moderate (see actionPermissions.mjs).
 */
import { prisma } from "../../../controllers/databaseController.js";
import { moveDiscussion } from "../../../controllers/forumController.js";
import { logForumEvent } from "../../forums/forumLog.mjs";

export function validate(payload = {}) {
  const errors = [];
  const id = Number(payload.discussionId);
  if (!Number.isInteger(id) || id <= 0) errors.push("forum_move: a valid discussionId is required.");
  const cat = Number(payload.categoryId);
  if (!Number.isInteger(cat) || cat <= 0) errors.push("forum_move: a valid categoryId is required.");
  return errors;
}

export function describe(payload = {}) {
  return `Move forum thread #${payload.discussionId} to category #${payload.categoryId}`;
}

export function preview(payload = {}) {
  return {
    summary: describe(payload),
    sideEffects: [
      "Moves the thread; if it has a free slug clash it gets a new slug (old links still redirect by id).",
      "A thread mirrored in a Discord forum is closed there and re-posted by the bridge, as for a manual move.",
    ],
  };
}

export async function run(payload = {}, ctx = {}) {
  const id = Number(payload.discussionId);
  const categoryId = Number(payload.categoryId);
  const [thread, category] = await Promise.all([
    prisma.forumDiscussions.findUnique({ where: { discussionId: id }, select: { categoryId: true } }),
    prisma.forumCategories.findUnique({ where: { categoryId }, select: { name: true } }),
  ]);
  if (!thread) return { status: "failed", message: `Forum thread #${id} was not found.` };
  if (!category) return { status: "failed", message: `Forum category #${categoryId} was not found.` };
  if (Number(thread.categoryId) === categoryId) {
    return { status: "succeeded", message: `Forum thread #${id} is already in ${category.name}.`, refs: { discussionId: id } };
  }
  await moveDiscussion(id, categoryId);
  const moved = await prisma.forumDiscussions
    .findUnique({ where: { discussionId: id }, select: { discussionId: true, slug: true, title: true } })
    .catch(() => null);
  const actor = ctx.job?.id ? `Scheduler (job ${ctx.job.id})` : "Scheduler";
  logForumEvent({
    action: "move",
    title: "Discussion Moved",
    discussion: moved || { discussionId: id },
    description: `**${moved?.title || `Discussion #${id}`}** moved to ${category.name}`,
    actor,
    actorField: "Moved By",
  });
  return { status: "succeeded", message: `Moved forum thread #${id} to ${category.name}`, refs: { discussionId: id, categoryId } };
}
