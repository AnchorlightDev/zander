/**
 * lib/mcp/tools/forms.mjs
 *
 * Form builder tools, behind zander.web.forms (the same node as Dashboard >
 * Forms): list forms, browse and read submissions, and record a decision on
 * one. Deciding goes through services/formReviewService.js, so the applicant
 * hears about it exactly as they would from the dashboard.
 */

import {
  countPendingByForm,
  getFormById,
  getFormBySlug,
  getSubmission,
  listForms,
  listSubmissions,
  withSubmitterNames,
} from "../../../controllers/formController.js";
import { applySubmissionReview, FormReviewError } from "../../../services/formReviewService.js";
import { formatAnswer, getAnswerImages, isDisplayType, SUBMISSION_STATUSES } from "../../formFields.js";
import { generateLog } from "../../../api/common.js";
import { ToolError } from "../protocol.mjs";
import { compact, requireAny, siteUrl } from "./helpers.mjs";

const NODE = ["zander.web.forms"];
const MAX_LIST = 50;

/** Find a form by numeric id, slug or exact name (case-insensitive). */
async function resolveForm(ref) {
  const text = String(ref ?? "").trim();
  if (!text) throw new ToolError("Name a form by id, slug or name.");
  if (/^\d+$/.test(text)) {
    const byId = await getFormById(Number(text));
    if (byId) return byId;
  }
  const bySlug = await getFormBySlug(text.toLowerCase());
  if (bySlug) return bySlug;
  const byName = (await listForms()).find((f) => f.name.toLowerCase() === text.toLowerCase());
  if (byName) return byName;
  throw new ToolError(`No form matches "${text}". Use forms_list to see them.`);
}

function submissionSummary(s) {
  return compact({
    submissionId: s.submissionId,
    form: s.form?.name,
    status: s.status,
    submittedBy: s.submitterName || undefined,
    submittedAt: s.createdAt,
    reviewedBy: s.reviewerName || undefined,
    reviewedAt: s.reviewedAt || undefined,
    url: siteUrl(`/dashboard/forms/submissions/view?submissionId=${s.submissionId}`),
  });
}

export const formTools = [
  {
    name: "forms_list",
    title: "List forms",
    feature: "forms",
    permission: NODE,
    description:
      "Every form with its status, whether it needs staff approval, how many submissions it has and how many are waiting for a decision.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async handler(_args, ctx) {
      requireAny(ctx.user, NODE, "view forms");
      const [forms, pending] = await Promise.all([listForms(), countPendingByForm()]);
      // countPendingByForm returns formId -> waiting count (approval forms only).
      const pendingFor = (formId) => pending.get(formId) ?? 0;
      return forms.map((f) => compact({
        formId: f.formId,
        name: f.name,
        slug: f.slug,
        status: f.status,
        requiresApproval: f.requiresReview !== false,
        fields: f.fieldCount,
        submissions: f.submissionCount,
        pending: pendingFor(f.formId),
        url: siteUrl(`/forms/${f.slug}`),
      }));
    },
  },
  {
    name: "forms_get",
    title: "Read a form",
    feature: "forms",
    permission: NODE,
    description:
      "One form by id, slug or name: its public link (to share in a post or announcement), status, whether it needs approval, and its questions.",
    inputSchema: {
      type: "object",
      properties: { form: { type: "string", description: "Form id, slug or name." } },
      required: ["form"],
    },
    annotations: { readOnlyHint: true },
    async handler({ form }, ctx) {
      requireAny(ctx.user, NODE, "view forms");
      const found = await resolveForm(form);
      // resolveForm may return a list row without fields; load the full form.
      const full = (await getFormById(found.formId)) || found;
      return compact({
        formId: full.formId,
        name: full.name,
        slug: full.slug,
        status: full.status,
        url: siteUrl(`/forms/${full.slug}`),
        requiresApproval: full.requiresReview !== false,
        description: full.description || undefined,
        questions: (full.fields || [])
          .filter((field) => !isDisplayType(field.fieldType))
          .map((field) => compact({
            question: field.label,
            type: field.fieldType,
            required: field.isRequired ? true : undefined,
          })),
        manage: siteUrl(`/dashboard/forms/${full.formId}/edit`),
      });
    },
  },
  {
    name: "forms_list_submissions",
    title: "List form submissions",
    feature: "forms",
    permission: NODE,
    description:
      "Recent submissions, newest first. Optionally only one form (by id, slug or name) and/or one status (pending, approved, denied).",
    inputSchema: {
      type: "object",
      properties: {
        form: { type: "string", description: "Form id, slug or name. Omit for every form." },
        status: { type: "string", enum: SUBMISSION_STATUSES, description: "Only submissions with this status." },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIST, description: `How many to return (default 20, max ${MAX_LIST}).` },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ form, status, limit }, ctx) {
      requireAny(ctx.user, NODE, "view form submissions");
      const formId = form ? (await resolveForm(form)).formId : null;
      const take = Math.min(Math.max(Number(limit) || 20, 1), MAX_LIST);
      const rows = await listSubmissions({ formId, status: status || null, limit: take });
      return (await withSubmitterNames(rows)).map(submissionSummary);
    },
  },
  {
    name: "forms_get_submission",
    title: "Read a form submission",
    feature: "forms",
    permission: NODE,
    description:
      "One submission in full: who sent it, its status and review notes, and every answer with its question.",
    inputSchema: {
      type: "object",
      properties: { submissionId: { type: "integer", description: "The submission number." } },
      required: ["submissionId"],
    },
    annotations: { readOnlyHint: true },
    async handler({ submissionId }, ctx) {
      requireAny(ctx.user, NODE, "view form submissions");
      const submission = await getSubmission(submissionId);
      if (!submission) throw new ToolError(`Submission #${submissionId} not found.`);
      const [named] = await withSubmitterNames([submission]);
      const answers = (submission.form?.fields || [])
        .filter((field) => !isDisplayType(field.fieldType))
        .map((field) => {
          const raw = submission.answers?.[field.fieldKey];
          const images = getAnswerImages(field, raw);
          return compact({
            question: field.label,
            answer: formatAnswer(field, raw),
            images: images?.length ? images : undefined,
          });
        });
      return compact({
        ...submissionSummary(named),
        requiresApproval: submission.form?.requiresReview !== false,
        reviewNotes: submission.reviewNotes || undefined,
        ticketId: submission.ticketId || undefined,
        answers,
      });
    },
  },
  {
    name: "forms_review_submission",
    title: "Approve or deny a form submission",
    feature: "forms",
    permission: NODE,
    description:
      "Record a decision on a submission (approved, denied, or back to pending). The applicant is told, along with any notes, in their ticket, the form's Discord channel and the submission's thread, exactly as from the dashboard. Confirm with the user first.",
    inputSchema: {
      type: "object",
      properties: {
        submissionId: { type: "integer" },
        status: { type: "string", enum: SUBMISSION_STATUSES },
        notes: { type: "string", description: "Optional. Sent to the applicant with the decision." },
      },
      required: ["submissionId", "status"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    async handler({ submissionId, status, notes }, ctx) {
      requireAny(ctx.user, NODE, "review form submissions");
      try {
        const updated = await applySubmissionReview({
          submissionId,
          status,
          reviewNotes: notes,
          reviewer: { userId: ctx.user.userId, username: ctx.user.username },
        });
        await generateLog(ctx.user.userId, "SUCCESS", "FORMS", `Marked submission #${submissionId} as ${status} (MCP)`).catch(() => {});
        return { message: `Submission #${submissionId} marked as ${status}.`, ...submissionSummary((await withSubmitterNames([updated]))[0]) };
      } catch (error) {
        if (error instanceof FormReviewError) throw new ToolError(error.message);
        throw error;
      }
    },
  },
];
