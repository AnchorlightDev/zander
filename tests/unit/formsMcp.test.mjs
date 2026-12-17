import { describe, it, expect, vi, beforeEach } from "vitest";

const forms = [
  { formId: 1, name: "Staff Application", slug: "staff-application", status: "open", requiresReview: true, fieldCount: 2, submissionCount: 3 },
  { formId: 2, name: "Feedback", slug: "feedback", status: "open", requiresReview: false, fieldCount: 1, submissionCount: 9 },
];
const fields = [
  { fieldKey: "age", label: "How old are you?", fieldType: "number" },
  { fieldKey: "intro", label: "Intro", fieldType: "heading" },
  { fieldKey: "why", label: "Why do you want to join?", fieldType: "textarea" },
];
const submission = {
  submissionId: 7, formId: 1, userId: 10, status: "pending", createdAt: "2026-11-30T00:00:00Z",
  answers: { age: 17, why: "To help out" }, reviewNotes: null, ticketId: 44,
  form: { formId: 1, name: "Staff Application", slug: "staff-application", requiresReview: true, fields },
};

const listSubmissions = vi.fn(async () => [submission]);
const applySubmissionReview = vi.fn(async () => ({ ...submission, status: "approved", reviewedBy: 5 }));

vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));
vi.mock("../../controllers/formController.js", () => ({
  listForms: vi.fn(async () => forms),
  countPendingByForm: vi.fn(async () => new Map([[1, 3]])),
  getFormById: vi.fn(async (id) => forms.find((f) => f.formId === id) || null),
  getFormBySlug: vi.fn(async (slug) => forms.find((f) => f.slug === slug) || null),
  getSubmission: vi.fn(async (id) => (Number(id) === 7 ? submission : null)),
  listSubmissions,
  withSubmitterNames: vi.fn(async (rows) => rows.map((r) => ({ ...r, submitterName: "Steve", reviewerName: r.reviewedBy ? "Mod" : null }))),
}));
vi.mock("../../services/formReviewService.js", () => {
  class FormReviewError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  return { applySubmissionReview, FormReviewError };
});
vi.mock("../../lib/formFields.js", () => ({
  SUBMISSION_STATUSES: ["pending", "approved", "denied"],
  isDisplayType: (type) => type === "heading",
  formatAnswer: (_field, value) => (value === undefined ? "" : String(value)),
  getAnswerImages: () => [],
}));

const { formTools } = await import("../../lib/mcp/tools/forms.mjs");
const tool = (name) => formTools.find((t) => t.name === name);
const staff = { userId: 5, username: "Mod", permissions: ["zander.web.forms"] };
const ctx = { user: staff };

describe("MCP forms tools", () => {
  beforeEach(() => vi.clearAllMocks());

  it("are all behind zander.web.forms and the forms module switch", () => {
    expect(formTools.map((t) => t.name)).toEqual([
      "forms_list", "forms_get", "forms_list_submissions", "forms_get_submission", "forms_review_submission",
    ]);
    for (const t of formTools) {
      expect(t.permission).toEqual(["zander.web.forms"]);
      expect(t.feature).toBe("forms");
    }
  });

  it("refuses a caller without the node", async () => {
    await expect(tool("forms_list").handler({}, { user: { permissions: [] } })).rejects.toThrow(/zander\.web\.forms/);
  });

  it("lists forms with their pending counts", async () => {
    const out = await tool("forms_list").handler({}, ctx);
    expect(out[0]).toMatchObject({ formId: 1, name: "Staff Application", pending: 3, requiresApproval: true });
    expect(out[1]).toMatchObject({ formId: 2, pending: 0, requiresApproval: false });
  });

  it("resolves a form by id, slug or name when listing submissions", async () => {
    for (const ref of ["1", "staff-application", "staff application"]) {
      await tool("forms_list_submissions").handler({ form: ref, limit: 500 }, ctx);
      expect(listSubmissions).toHaveBeenLastCalledWith({ formId: 1, status: null, limit: 50 });
    }
    await expect(tool("forms_list_submissions").handler({ form: "nope" }, ctx)).rejects.toThrow(/No form matches/);
  });

  it("reads a submission with each question and answer, skipping display-only fields", async () => {
    const out = await tool("forms_get_submission").handler({ submissionId: 7 }, ctx);
    expect(out).toMatchObject({ submissionId: 7, submittedBy: "Steve", status: "pending", ticketId: 44 });
    expect(out.answers).toEqual([
      { question: "How old are you?", answer: "17" },
      { question: "Why do you want to join?", answer: "To help out" },
    ]);
    await expect(tool("forms_get_submission").handler({ submissionId: 99 }, ctx)).rejects.toThrow(/not found/);
  });

  it("reviews through the shared service, as the signed-in staff member", async () => {
    const out = await tool("forms_review_submission").handler({ submissionId: 7, status: "approved", notes: "Welcome!" }, ctx);
    expect(applySubmissionReview).toHaveBeenCalledWith({
      submissionId: 7, status: "approved", reviewNotes: "Welcome!", reviewer: { userId: 5, username: "Mod" },
    });
    expect(out.message).toBe("Submission #7 marked as approved.");
  });

  it("turns a review refusal into a readable tool error", async () => {
    const { FormReviewError } = await import("../../services/formReviewService.js");
    applySubmissionReview.mockRejectedValueOnce(new FormReviewError("no_approvals", "This form does not use approvals."));
    await expect(
      tool("forms_review_submission").handler({ submissionId: 7, status: "approved" }, ctx)
    ).rejects.toThrow("This form does not use approvals.");
  });
});
