import { describe, it, expect, vi, beforeEach } from "vitest";

// A tiny stand-in for the votes table. Every query yields once, so two
// requests interleave the way two connections do. `SELECT ... FOR UPDATE`
// inside a transaction holds a lock until that transaction ends, which is the
// only thing that makes the check-then-insert safe.

const s = vi.hoisted(() => ({ votes: [], poll: null, lockTail: Promise.resolve() }));

vi.mock("../../controllers/databaseController.js", () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  async function run(sql, params) {
    await tick();
    const text = sql.replace(/\s+/g, " ").trim();
    if (/^SELECT pollId, allowMultiple/.test(text)) return s.poll && s.poll.pollId === params[0] ? [s.poll] : [];
    if (/^SELECT pollId FROM forumPolls/.test(text)) return [{ pollId: params[0] }];
    if (/^SELECT optionId FROM forumPollOptions/.test(text)) {
      return params.slice(1).filter((id) => [1, 2, 3].includes(id)).map((optionId) => ({ optionId }));
    }
    if (/^SELECT voteId FROM forumPollVotes/.test(text)) {
      return s.votes.filter((v) => v.pollId === params[0] && v.userId === params[1]).slice(0, 1);
    }
    if (/^DELETE FROM forumPollVotes/.test(text)) {
      s.votes = s.votes.filter((v) => !(v.pollId === params[0] && v.userId === params[1]));
      return { affectedRows: 1 };
    }
    if (/^INSERT IGNORE INTO forumPollVotes/.test(text)) {
      const [pollId, optionId, userId] = params;
      if (!s.votes.some((v) => v.pollId === pollId && v.optionId === optionId && v.userId === userId)) {
        s.votes.push({ voteId: s.votes.length + 1, pollId, optionId, userId });
      }
      return { affectedRows: 1 };
    }
    throw new Error(`Unexpected SQL in test: ${text}`);
  }

  return {
    default: {
      query: (sql, params, cb) => run(sql, params).then((rows) => cb(null, rows), (err) => cb(err)),
    },
    withPoolTransaction: async (fn) => {
      let release = null;
      const q = async (sql, params = []) => {
        if (/FOR UPDATE/i.test(sql) && !release) {
          const previous = s.lockTail;
          s.lockTail = new Promise((resolve) => { release = resolve; });
          await previous;
        }
        return run(sql, params);
      };
      try {
        return await fn(q);
      } finally {
        if (release) release();
      }
    },
  };
});

const { castVote, changeVote } = await import("../../controllers/forumPollController.js");

beforeEach(() => {
  s.votes = [];
  s.lockTail = Promise.resolve();
  s.poll = { pollId: 7, allowMultiple: 0, allowVoteChange: 0, expiresAt: null };
});

describe("castVote", () => {
  it("records a single vote", async () => {
    await castVote(7, 50, [1]);
    expect(s.votes.map((v) => v.optionId)).toEqual([1]);
  });

  it("keeps one choice when two votes arrive at the same moment", async () => {
    const results = await Promise.allSettled([castVote(7, 50, [1]), castVote(7, 50, [2])]);
    expect(s.votes.filter((v) => v.userId === 50)).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected").reason.message).toBe("You have already voted on this poll.");
  });

  it("still refuses a second vote made later", async () => {
    await castVote(7, 50, [1]);
    await expect(castVote(7, 50, [2])).rejects.toThrow("already voted");
    expect(s.votes).toHaveLength(1);
  });

  it("stores every choice of a multiple-choice vote", async () => {
    s.poll.allowMultiple = 1;
    await castVote(7, 50, [1, 3]);
    expect(s.votes.map((v) => v.optionId).sort()).toEqual([1, 3]);
  });
});

describe("changeVote", () => {
  it("keeps one choice when two changes arrive at the same moment", async () => {
    s.poll.allowVoteChange = 1;
    await castVote(7, 50, [3]);
    await Promise.all([changeVote(7, 50, [1]), changeVote(7, 50, [2])]);
    expect(s.votes.filter((v) => v.userId === 50)).toHaveLength(1);
  });

  it("replaces the old choice", async () => {
    s.poll.allowVoteChange = 1;
    await castVote(7, 50, [3]);
    await changeVote(7, 50, [2]);
    expect(s.votes.map((v) => v.optionId)).toEqual([2]);
  });
});
