import { describe, it, expect, vi, beforeEach } from "vitest";

const publishEventNow = vi.fn(async (id) => ({ eventId: id, title: "Ornament Competition" }));
const setDiscussionFlags = vi.fn(async () => {});
const moveDiscussion = vi.fn(async () => {});
const setJobEnabled = vi.fn(async () => {});
const threads = { 39: { discussionId: 39, categoryId: 7 } };
const categories = { 3: { name: "Events" } };

vi.mock("../../services/eventPublishService.js", () => ({ publishEventNow }));
vi.mock("../../controllers/forumController.js", () => ({ setDiscussionFlags, moveDiscussion }));
vi.mock("../../controllers/databaseController.js", () => ({
  prisma: {
    forumDiscussions: { findUnique: vi.fn(async ({ where }) => threads[where.discussionId] || null) },
    forumCategories: { findUnique: vi.fn(async ({ where }) => categories[where.categoryId] || null) },
  },
}));
vi.mock("../../services/schedulerJobService.mjs", () => ({
  getJob: vi.fn(async (id) => (id === 57 ? { id: 57, title: "Reminders" } : null)),
  setJobEnabled,
}));

const eventPublish = await import("../../lib/scheduler/actions/event_publish.mjs");
const forumSetFlags = await import("../../lib/scheduler/actions/forum_set_flags.mjs");
const forumMove = await import("../../lib/scheduler/actions/forum_move.mjs");
const setEnabled = await import("../../lib/scheduler/actions/scheduler_set_enabled.mjs");

beforeEach(() => vi.clearAllMocks());

describe("event_publish", () => {
  it("validates its payload", () => {
    expect(eventPublish.validate({ eventId: 218 })).toEqual([]);
    expect(eventPublish.validate({})).toHaveLength(1);
    expect(eventPublish.validate({ eventId: 1, suppressDiscordMessage: "yes" })).toHaveLength(1);
  });

  it("publishes through the shared path, naming the job", async () => {
    const r = await eventPublish.run({ eventId: 218, suppressDiscordMessage: true }, { job: { id: 56 } });
    expect(publishEventNow).toHaveBeenCalledWith(218, { actorId: null, actorName: "Scheduler (job 56)", suppressDiscordMessage: true });
    expect(r).toMatchObject({ status: "succeeded", refs: { eventId: 218 } });
  });

  it("fails cleanly with the reason when it cannot publish", async () => {
    publishEventNow.mockRejectedValueOnce(new Error("Event #218 is already published."));
    expect(await eventPublish.run({ eventId: 218 })).toEqual({ status: "failed", message: "Event #218 is already published." });
  });

  it("previews whether the Discord message is skipped", () => {
    expect(eventPublish.describe({ eventId: 218, suppressDiscordMessage: true })).toBe("Publish event #218 (no Discord message)");
  });
});

describe("forum_set_flags", () => {
  it("needs a thread and at least one boolean flag", () => {
    expect(forumSetFlags.validate({ discussionId: 39, archived: false, locked: false })).toEqual([]);
    expect(forumSetFlags.validate({ discussionId: 39 })).toHaveLength(1);
    expect(forumSetFlags.validate({ discussionId: 39, locked: "no" })).toHaveLength(1);
  });

  it("sets only the given flags, mapped to the database columns", async () => {
    const r = await forumSetFlags.run({ discussionId: 39, archived: false, locked: false });
    expect(setDiscussionFlags).toHaveBeenCalledWith(39, { isArchived: false, isLocked: false });
    expect(r.message).toBe("Forum thread #39: unlocked, unarchived");
    expect((await forumSetFlags.run({ discussionId: 1, locked: true })).status).toBe("failed");
  });
});

describe("forum_move", () => {
  it("moves the thread and reports the category name", async () => {
    const r = await forumMove.run({ discussionId: 39, categoryId: 3 });
    expect(moveDiscussion).toHaveBeenCalledWith(39, 3);
    expect(r).toMatchObject({ status: "succeeded", message: "Moved forum thread #39 to Events" });
  });

  it("fails for a missing thread or category, and is a no-op if already there", async () => {
    expect((await forumMove.run({ discussionId: 1, categoryId: 3 })).status).toBe("failed");
    expect((await forumMove.run({ discussionId: 39, categoryId: 99 })).status).toBe("failed");
    threads[40] = { discussionId: 40, categoryId: 3 };
    expect((await forumMove.run({ discussionId: 40, categoryId: 3 })).status).toBe("succeeded");
    expect(moveDiscussion).not.toHaveBeenCalled();
  });
});

describe("scheduler_set_enabled", () => {
  it("needs a job id and a boolean", () => {
    expect(setEnabled.validate({ jobId: 57, enabled: true })).toEqual([]);
    expect(setEnabled.validate({ jobId: 57 })).toHaveLength(1);
  });

  it("switches the other job and refuses to target itself", async () => {
    const r = await setEnabled.run({ jobId: 57, enabled: true }, { job: { id: 56 } });
    expect(setJobEnabled).toHaveBeenCalledWith(57, true);
    expect(r.message).toBe('Enabled scheduled job #57 "Reminders"');
    expect((await setEnabled.run({ jobId: 56, enabled: true }, { job: { id: 56 } })).message).toMatch(/itself/);
    expect((await setEnabled.run({ jobId: 99, enabled: true }, {})).status).toBe("failed");
  });
});
