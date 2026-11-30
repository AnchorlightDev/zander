import { describe, it, expect, vi, beforeEach } from "vitest";

const base = {
  submissionId: 7,
  discordThreadId: "thread-1",
  ticketId: 44,
  form: { requiresReview: true, discordChannelId: "chan-1" },
};
let current = base;

const reviewSubmission = vi.fn(async () => {});
const notifySubmissionReviewed = vi.fn(async () => {});
const postReviewToThread = vi.fn(async () => {});
const postReviewToTicket = vi.fn(async () => {});

vi.mock("../../controllers/formController.js", () => ({
  getSubmission: vi.fn(async () => current),
  reviewSubmission,
}));
vi.mock("../../lib/formFields.js", () => ({
  isValidSubmissionStatus: (s) => ["pending", "approved", "denied"].includes(s),
}));
vi.mock("../../services/formDiscordService.js", () => ({ notifySubmissionReviewed, postReviewToThread }));
vi.mock("../../services/formTicketService.js", () => ({ postReviewToTicket }));

const { applySubmissionReview, FormReviewError } = await import("../../services/formReviewService.js");
const reviewer = { userId: 5, username: "Mod" };

describe("applySubmissionReview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    current = base;
  });

  it("saves the decision then tells the channel, the thread and the ticket", async () => {
    await applySubmissionReview({ submissionId: 7, status: "approved", reviewNotes: "Welcome", reviewer });
    expect(reviewSubmission).toHaveBeenCalledWith({ submissionId: 7, status: "approved", reviewNotes: "Welcome", reviewedBy: 5 });
    expect(notifySubmissionReviewed).toHaveBeenCalledTimes(1);
    expect(postReviewToThread).toHaveBeenCalledTimes(1);
    expect(postReviewToTicket).toHaveBeenCalledWith({ submission: base, status: "approved", reviewer: "Mod" });
  });

  it("keeps notifying the others when one Discord notice fails", async () => {
    notifySubmissionReviewed.mockRejectedValueOnce(new Error("discord down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await applySubmissionReview({ submissionId: 7, status: "denied", reviewer });
    expect(postReviewToThread).toHaveBeenCalledTimes(1);
    expect(postReviewToTicket).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("refuses a bad status, a missing submission and a form without approvals", async () => {
    await expect(applySubmissionReview({ submissionId: 7, status: "maybe", reviewer })).rejects.toMatchObject({ code: "invalid_status" });
    current = null;
    await expect(applySubmissionReview({ submissionId: 7, status: "approved", reviewer })).rejects.toMatchObject({ code: "not_found" });
    current = { ...base, form: { requiresReview: false } };
    await expect(applySubmissionReview({ submissionId: 7, status: "approved", reviewer })).rejects.toBeInstanceOf(FormReviewError);
    expect(reviewSubmission).not.toHaveBeenCalled();
  });
});
