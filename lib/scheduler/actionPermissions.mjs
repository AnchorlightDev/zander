/**
 * lib/scheduler/actionPermissions.mjs
 *
 * Some scheduler actions do something the person scheduling it could not
 * otherwise do with just zander.web.scheduler: publishing an event is a
 * reviewer's decision, and locking or moving a forum thread needs the forum
 * moderation nodes. So saving or enabling a job checks that its author holds
 * what each of its actions needs, the same nodes as doing it by hand.
 *
 * scheduler_set_enabled is checked through the job it targets: arming a job
 * needs whatever that job's actions need, so it cannot be used to sneak in an
 * action its author could not have scheduled directly.
 */
import { hasPermission } from "../discord/permissions.mjs";

const EVENTS_REVIEW = "zander.web.events.review";
const FORUM_MODERATE = "zander.forums.moderate";
const FORUM_FLAG_NODES = {
  locked: "zander.forums.discussion.lock",
  pinned: "zander.forums.discussion.sticky",
  archived: "zander.forums.discussion.archive",
};

const holdsAny = (permissions, nodes) => nodes.some((node) => hasPermission(permissions, node));

/** Requirements for one action: a list of { nodes (any of), what }. */
export function requirementsFor(actionType, payload = {}) {
  switch (actionType) {
    case "event_publish":
      return [{ nodes: [EVENTS_REVIEW], what: "schedule an event to publish" }];
    case "forum_set_flags":
      return Object.keys(FORUM_FLAG_NODES)
        .filter((flag) => typeof payload[flag] === "boolean")
        .map((flag) => ({ nodes: [FORUM_FLAG_NODES[flag], FORUM_MODERATE], what: `schedule changing a thread's ${flag} flag` }));
    case "forum_move":
      return [{ nodes: [FORUM_MODERATE], what: "schedule moving a forum thread" }];
    default:
      return [];
  }
}

/**
 * Error strings for the actions this person may not schedule. Empty when all
 * is allowed.
 *
 * @param {Array<{actionType: string, payload?: object}>} actions
 * @param {string[]} permissions  the author's permission nodes
 * @param {{ loadJob?: (id: number) => Promise<object|null>, depth?: number, seen?: Set<number> }} [options]
 *        loadJob resolves a scheduler_set_enabled target so its actions are checked too
 */
export async function actionPermissionErrors(actions, permissions, { loadJob, depth = 0, seen = new Set() } = {}) {
  const errors = [];
  for (const [i, action] of (actions || []).entries()) {
    const label = depth ? `Job #${[...seen].at(-1)} action ${i + 1}` : `Action ${i + 1}`;
    for (const req of requirementsFor(action.actionType, action.payload || {})) {
      if (!holdsAny(permissions, req.nodes)) {
        errors.push(`${label}: you need ${req.nodes.join(" or ")} to ${req.what}.`);
      }
    }
    if (action.actionType === "scheduler_set_enabled" && action.payload?.enabled === true && loadJob) {
      const targetId = Number(action.payload.jobId);
      // A chain of jobs enabling jobs is followed a few levels; a loop is not.
      if (!Number.isInteger(targetId) || seen.has(targetId) || depth >= 3) continue;
      const target = await loadJob(targetId);
      if (!target) continue; // validate() and the run itself report a missing job
      const nested = await actionPermissionErrors(target.actions || [], permissions, {
        loadJob,
        depth: depth + 1,
        seen: new Set([...seen, targetId]),
      });
      errors.push(...nested);
    }
  }
  return errors;
}
