import { describe, expect, it } from "vitest";
import { parseVote, parseVoteRank, parseVoteReward, parseVoteSite, previousMonth, startOfMonth, temporaryRankCommand } from "../../lib/votes.mjs";
import { resolveScope } from "../../lib/apiKeys.js";

const now = Date.parse("2026-03-10T12:00:00Z");
const vote = { username: "Steve", serviceName: "PMC", timestamp: "1", receivedAt: now - 1000 };

describe("parseVote", () => {
  it("gives the same key when several servers report one vote", () => {
    const first = parseVote(vote, now);
    const second = parseVote({ ...vote, username: "steve", serviceName: "pmc", receivedAt: now - 50 }, now);
    expect(second.dedupeKey).toBe(first.dedupeKey);
  });

  it("gives a new key for another player, site, timestamp or day", () => {
    const keys = [
      vote,
      { ...vote, username: "Alex" },
      { ...vote, serviceName: "Other" },
      { ...vote, timestamp: "2" },
      { ...vote, receivedAt: now - 24 * 3600_000 },
    ].map((v) => parseVote(v, now).dedupeKey);
    expect(new Set(keys).size).toBe(5);
  });

  it("refuses names that are not Minecraft names, and accepts Bedrock ones", () => {
    for (const username of ["", "a b", "x; op me", "a".repeat(17), null, 5]) expect(parseVote({ ...vote, username }, now)).toBeNull();
    expect(parseVote({ ...vote, username: ".Steve" }, now).username).toBe(".Steve");
    expect(parseVote({ ...vote, serviceName: "" }, now)).toBeNull();
    expect(parseVote(undefined, now)).toBeNull();
  });

  it("uses the current time when the reported one is in the future, too old or missing", () => {
    for (const receivedAt of [now + 5000, now - 30 * 24 * 3600_000, undefined]) {
      expect(parseVote({ ...vote, receivedAt }, now).votedAt.getTime()).toBe(now);
    }
  });
});

describe("dashboard forms", () => {
  it("checks a voting site", () => {
    const site = { name: "PMC", url: "https://pmc.test/vote", serviceName: "PMC.com", position: "2" };
    expect(parseVoteSite(site).value).toEqual({ ...site, position: 2 });
    expect(parseVoteSite({ ...site, url: "javascript:alert(1)" }).error).toBeTruthy();
    expect(parseVoteSite({ ...site, name: " " }).error).toBeTruthy();
  });

  it("checks a reward", () => {
    expect(parseVoteReward({ serverSlug: "any", command: "/give {{ username }} diamond" }, []).value).toEqual({
      serverSlug: "any", command: "give {{ username }} diamond", monthly: false,
    });
    expect(parseVoteReward({ serverSlug: "any", command: "x", monthly: "1" }, []).value.monthly).toBe(true);
    expect(parseVoteReward({ serverSlug: "gone", command: "say hi" }, ["survival"]).error).toBeTruthy();
    expect(parseVoteReward({ serverSlug: "survival", command: "say a\nop b" }, ["survival"]).error).toBeTruthy();
  });
});

it("starts the month at midnight UTC", () => {
  expect(startOfMonth(new Date(now)).toISOString()).toBe("2026-03-01T00:00:00.000Z");
});

it("finds the month before, across a new year", () => {
  const month = previousMonth(new Date("2026-01-01T00:30:00Z"));
  expect([month.key, month.name]).toEqual(["2025-12", "December 2025"]);
  expect([month.start, month.end].map((d) => d.toISOString())).toEqual(["2025-12-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"]);
});

it("gives the winner's rank until the next month ends", () => {
  const month = previousMonth(new Date("2025-12-01T01:05:00Z"));
  expect(month.prizeEnd.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  const at = new Date("2025-12-31T23:59:00Z");
  expect(temporaryRankCommand("Steve", "topvoter", month.prizeEnd, at)).toBe("lp user Steve parent addtemp topvoter 60s replace");
  expect(() => temporaryRankCommand("Steve", "a b", month.prizeEnd, at)).toThrow();
  expect(() => temporaryRankCommand("x; op me", "topvoter", month.prizeEnd, at)).toThrow();
});

it("only accepts a rank that exists", () => {
  expect(parseVoteRank({ serverSlug: "any", rankGroup: "topvoter" }, [], ["topvoter"]).value).toEqual({
    serverSlug: "any", rankGroup: "topvoter", command: "", monthly: true,
  });
  expect(parseVoteRank({ serverSlug: "any", rankGroup: "gone" }, [], ["topvoter"]).error).toBeTruthy();
});

it("lets a server's bridge key send votes", () => {
  expect(resolveScope("/api/votes")).toBe("bridge");
});
