/**
 * services/formReviewService.js
 *
 * Recording a decision on a form submission, shared by the dashboard
 * (routes/dashboard/forms.js) and the MCP forms tools so both do exactly the
 * same thing: save the decision, then tell the form's Discord channel, the
 * submission's forum thread and the applicant's ticket.
 */

import { getSubmission, reviewSubmission } from "../controllers/formController.js";
import { isValidSubmissionStatus } from "../lib/formFields.js";
import { notifySubmissionReviewed, postReviewToThread } from "./formDiscordService.js";
import { postReviewToTicket } from "./formTicketService.js";

export class FormReviewError extends Error {
  /** @param {"invalid_status"|"not_found"|"no_approvals"} code */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * @param {object} input
 * @param {number|string} input.submissionId
 * @param {string} input.status        pending | approved | denied
 * @param {string} [input.reviewNotes] forwarded to the applicant with the decision
 * @param {{ userId?: number|null, username?: string|null }} [input.reviewer]
 * @returns {Promise<object>} the updated submission
 * @throws {FormReviewError} for a bad status, a missing submission, or a form without approvals
 */
export async function applySubmissionReview({ submissionId, status, reviewNotes, reviewer = {} }) {
  if (!isValidSubmissionStatus(status)) {
    throw new FormReviewError("invalid_status", "That is not a valid submission status.");
  }

  const existing = await getSubmission(submissionId);
  if (!existing) {
    throw new FormReviewError("not_found", "Submission not found.");
  }
  // The decision UI is hidden for forms with approvals off, but a hidden
  // control is not a check: deciding one anyway would DM the applicant and
  // post an approval into their ticket.
  if (existing.form?.requiresReview === false) {
    throw new FormReviewError("no_approvals", "This form does not use approvals.");
  }

  await reviewSubmission({
    submissionId,
    status,
    reviewNotes,
    reviewedBy: reviewer.userId ?? null,
  });

  const submission = await getSubmission(submissionId);
  const reviewerName = reviewer.username ?? null;

  // Each notice is best-effort and independent: the decision is already
  // saved, so a Discord failure must neither undo it nor stop the others.
  const notices = [];
  if (submission?.form?.discordChannelId) {
    notices.push(() => notifySubmissionReviewed({
      form: submission.form,
      submissionId: submission.submissionId,
      status,
      reviewer: reviewerName,
    }));
  }
  // And into the submission's own forum thread, so it does not stop at
  // "here is the application" and never say what happened to it.
  if (submission?.discordThreadId) {
    notices.push(() => postReviewToThread({ submission, status, reviewer: reviewerName }));
  }
  // Tell the submitter directly, in the ticket opened for them.
  if (submission?.ticketId) {
    notices.push(() => postReviewToTicket({ submission, status, reviewer: reviewerName }));
  }
  for (const notice of notices) {
    try {
      await notice();
    } catch (error) {
      console.error(`[forms] review notice failed for submission #${submissionId}:`, error);
    }
  }

  return submission;
}
