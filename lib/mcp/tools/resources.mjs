/**
 * lib/mcp/tools/resources.mjs
 *
 * Community resources (links, apps and tools listed at /resources), with the
 * same rules as the dashboard (routes/dashboard/resources.js):
 *   - anyone signed in may list published resources and suggest one;
 *   - reviewers (zander.web.resources.review) see pending and rejected
 *     suggestions and vote;
 *   - managers (zander.web.resources) also decide a suggestion outright.
 * Votes, decisions and suggestions go through services/resourceReviewService.js,
 * so the Discord review message and the submitter are updated as from the site.
 */

import {
  getResourceById,
  listCategories,
  listResources,
} from "../../../controllers/resourceController.js";
import {
  castVote,
  decideManually,
  getTally,
  getVoterNames,
  submitResource,
} from "../../../services/resourceReviewService.js";
import { MANAGE_PERMISSION, RESOURCE_STATUSES, REVIEW_PERMISSION, VOTES, isOverdue } from "../../resources.mjs";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { compact, holdsAny, requireAny, siteUrl } from "./helpers.mjs";

const STAFF = [REVIEW_PERMISSION, MANAGE_PERMISSION];

/** Find a category by numeric id, slug or exact name (case-insensitive). */
export async function resolveCategory(ref) {
  const text = String(ref ?? "").trim();
  const categories = await listCategories();
  const match = categories.find((c) =>
    String(c.categoryId) === text
    || String(c.slug || "").toLowerCase() === text.toLowerCase()
    || String(c.name || "").toLowerCase() === text.toLowerCase());
  if (!match) {
    throw new ToolError(`No resource category matches "${text}". Categories: ${categories.map((c) => c.name).join(", ") || "none"}.`);
  }
  return match;
}

function resourceView(r) {
  return compact({
    resourceId: r.resourceId,
    title: r.title,
    url: r.url,
    description: r.description,
    category: r.category?.name,
    status: r.status,
    suggestedBy: r.submittedByName || undefined,
    deadline: r.status === "pending" ? r.deadlineAt || undefined : undefined,
    overdue: r.status === "pending" ? isOverdue(r) : undefined,
    decidedAt: r.decidedAt || undefined,
    decision: r.decisionMethod || undefined, // vote, override or manual
  });
}

export const resourceTools = [
  {
    name: "resources_list_categories",
    title: "List resource categories",
    feature: "resources",
    description: "The categories community resources are filed under.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler() {
      return (await listCategories()).map((c) => compact({
        categoryId: c.categoryId,
        name: c.name,
        slug: c.slug,
        description: c.description || undefined,
      }));
    },
  },
  {
    name: "resources_list",
    title: "List resources",
    feature: "resources",
    description:
      "Community resources by status. Published (approved) ones are visible to anyone; pending and rejected suggestions need resource reviewer or manager access. Pending ones come soonest-deadline first.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: RESOURCE_STATUSES, description: "Default approved." },
        category: { type: "string", description: "Only this category (id, slug or name)." },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ status = "approved", category } = {}, ctx) {
      if (!RESOURCE_STATUSES.includes(status)) throw new ToolError(`status must be one of ${RESOURCE_STATUSES.join(", ")}.`);
      if (status !== "approved") requireAny(ctx.user, STAFF, `see ${status} resource suggestions`);
      const categoryId = category ? (await resolveCategory(category)).categoryId : null;
      const rows = await listResources(status);
      return rows.filter((r) => categoryId === null || r.categoryId === categoryId).map(resourceView);
    },
  },
  {
    name: "resources_get",
    title: "Read a resource suggestion",
    feature: "resources",
    permission: STAFF,
    description: "One resource or suggestion in full, including its vote tally, who voted each way, and its deadline.",
    inputSchema: {
      type: "object",
      properties: { resourceId: { type: "integer" } },
      required: ["resourceId"],
    },
    annotations: { readOnlyHint: true },
    async handler({ resourceId }, ctx) {
      requireAny(ctx.user, STAFF, "review resource suggestions");
      const resource = await getResourceById(resourceId);
      if (!resource) throw new ToolError(`Resource #${resourceId} not found.`);
      const [tally, voters] = await Promise.all([getTally(resource), getVoterNames(resource)]);
      return compact({
        ...resourceView(resource),
        votes: { approve: tally.approve, reject: tally.reject, needed: tally.needed, reviewers: tally.eligible },
        approvedBy: voters.approve.length ? voters.approve : undefined,
        rejectedBy: voters.reject.length ? voters.reject : undefined,
        reviewUrl: siteUrl("/dashboard/resources?tab=review"),
      });
    },
  },
  {
    name: "resources_vote",
    title: "Vote on a resource suggestion",
    feature: "resources",
    permission: [REVIEW_PERMISSION],
    description:
      "Cast or change your vote (approve or reject) on a pending suggestion, as a resource reviewer. A majority of reviewers settles it, and the submitter is told.",
    inputSchema: {
      type: "object",
      properties: {
        resourceId: { type: "integer" },
        vote: { type: "string", enum: VOTES },
      },
      required: ["resourceId", "vote"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ resourceId, vote }, ctx) {
      requireAny(ctx.user, [REVIEW_PERMISSION], "vote on resource suggestions");
      const result = await castVote(resourceId, ctx.user.userId, vote);
      if (!result.ok) throw new ToolError(result.error);
      await generateLog(ctx.user.userId, "SUCCESS", "RESOURCES", `Voted ${vote} on resource #${resourceId} (MCP)`).catch(() => {});
      return compact({
        message: result.decided
          ? `Vote recorded; the suggestion is now ${result.resource.status}.`
          : `Vote recorded (${result.tally.approve} approve, ${result.tally.reject} reject, ${result.tally.needed} needed).`,
        ...resourceView(result.resource),
      });
    },
  },
  {
    name: "resources_decide",
    title: "Approve or reject a resource now",
    feature: "resources",
    permission: [MANAGE_PERMISSION],
    description:
      "As a resource manager, approve or reject a pending suggestion straight away, overriding the vote (or settling one the vote left undecided after its deadline). Published resources appear on /resources. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        resourceId: { type: "integer" },
        decision: { type: "string", enum: ["approved", "rejected"] },
      },
      required: ["resourceId", "decision"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ resourceId, decision }, ctx) {
      requireAny(ctx.user, [MANAGE_PERMISSION], "decide resource suggestions");
      const result = await decideManually(resourceId, decision, ctx.user.userId);
      if (!result.ok) throw new ToolError(result.error);
      await generateLog(ctx.user.userId, "SUCCESS", "RESOURCES", `Marked resource #${resourceId} ${decision} (MCP)`).catch(() => {});
      return { message: `Resource #${resourceId} ${decision}.`, ...resourceView(result.resource) };
    },
  },
  {
    name: "resources_suggest",
    title: "Suggest a resource",
    feature: "resources",
    description:
      "Suggest a link, app or tool for /resources, as the signed-in member. It goes to the reviewers for a vote, exactly like the site's suggestion form. Confirm the details with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "Category id, slug or name (see resources_list_categories)." },
        title: { type: "string", maxLength: 100 },
        description: { type: "string", maxLength: 500 },
        url: { type: "string", description: "http:// or https:// link." },
      },
      required: ["category", "title", "description", "url"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ category, title, description, url }, ctx) {
      const { categoryId } = await resolveCategory(category);
      const result = await submitResource(
        { categoryId, title, description, url },
        { userId: ctx.user.userId, name: ctx.user.username, discordId: ctx.user.discordId || null },
        "web"
      );
      if (!result.ok) throw new ToolError(result.errors.join(" "));
      return {
        message: `Suggested "${result.resource.title}" for review.`,
        ...resourceView(result.resource),
        canVote: holdsAny(ctx.user, [REVIEW_PERMISSION]) || undefined,
      };
    },
  },
];
