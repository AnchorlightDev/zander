import { describe, it, expect } from "vitest";
import { actionPermissionErrors, requirementsFor } from "../../lib/scheduler/actionPermissions.mjs";

const SCHEDULER = ["zander.web.scheduler"];
const REVIEWER = [...SCHEDULER, "zander.web.events.review"];
const MODERATOR = [...SCHEDULER, "zander.forums.moderate"];

describe("requirementsFor", () => {
  it("leaves existing action types unrestricted", () => {
    for (const type of ["command", "broadcast", "discord_message", "forum_publish", "wrapped"]) {
      expect(requirementsFor(type, {})).toEqual([]);
    }
  });

  it("asks only for the forum flags actually being changed", () => {
    expect(requirementsFor("forum_set_flags", { discussionId: 1, locked: false })).toHaveLength(1);
    expect(requirementsFor("forum_set_flags", { discussionId: 1, locked: true, archived: false })).toHaveLength(2);
  });
});

describe("actionPermissionErrors", () => {
  it("lets a reviewer schedule an event publish, but not a scheduler-only user", async () => {
    const actions = [{ actionType: "event_publish", payload: { eventId: 218 } }];
    expect(await actionPermissionErrors(actions, REVIEWER)).toEqual([]);
    const errors = await actionPermissionErrors(actions, SCHEDULER);
    expect(errors).toEqual(["Action 1: you need zander.web.events.review to schedule an event to publish."]);
  });

  it("accepts either the specific forum node or moderate", async () => {
    const lock = [{ actionType: "forum_set_flags", payload: { discussionId: 39, locked: false } }];
    expect(await actionPermissionErrors(lock, [...SCHEDULER, "zander.forums.discussion.lock"])).toEqual([]);
    expect(await actionPermissionErrors(lock, MODERATOR)).toEqual([]);
    expect(await actionPermissionErrors(lock, SCHEDULER)).toHaveLength(1);
    const move = [{ actionType: "forum_move", payload: { discussionId: 39, categoryId: 3 } }];
    expect(await actionPermissionErrors(move, [...SCHEDULER, "zander.forums.discussion.lock"])).toHaveLength(1);
    expect(await actionPermissionErrors(move, MODERATOR)).toEqual([]);
  });

  it("honours wildcards", async () => {
    const actions = [{ actionType: "event_publish", payload: { eventId: 1 } }];
    expect(await actionPermissionErrors(actions, ["zander.web.*"])).toEqual([]);
  });

  it("checks the actions of a job that scheduler_set_enabled would switch on", async () => {
    const jobs = {
      56: { id: 56, actions: [{ actionType: "event_publish", payload: { eventId: 218 } }] },
      57: { id: 57, actions: [{ actionType: "broadcast", payload: { message: "hi" } }] },
    };
    const loadJob = async (id) => jobs[id] || null;
    const arm56 = [{ actionType: "scheduler_set_enabled", payload: { jobId: 56, enabled: true } }];
    const errors = await actionPermissionErrors(arm56, SCHEDULER, { loadJob });
    expect(errors).toEqual(["Job #56 action 1: you need zander.web.events.review to schedule an event to publish."]);
    expect(await actionPermissionErrors(arm56, REVIEWER, { loadJob })).toEqual([]);
    // Switching a job OFF, or arming a harmless one, needs nothing extra.
    expect(await actionPermissionErrors([{ actionType: "scheduler_set_enabled", payload: { jobId: 56, enabled: false } }], SCHEDULER, { loadJob })).toEqual([]);
    expect(await actionPermissionErrors([{ actionType: "scheduler_set_enabled", payload: { jobId: 57, enabled: true } }], SCHEDULER, { loadJob })).toEqual([]);
  });

  it("does not loop forever on jobs that enable each other", async () => {
    const jobs = {
      1: { id: 1, actions: [{ actionType: "scheduler_set_enabled", payload: { jobId: 2, enabled: true } }] },
      2: { id: 2, actions: [{ actionType: "scheduler_set_enabled", payload: { jobId: 1, enabled: true } }] },
    };
    const errors = await actionPermissionErrors(jobs[1].actions, SCHEDULER, { loadJob: async (id) => jobs[id] });
    expect(errors).toEqual([]);
  });
});
