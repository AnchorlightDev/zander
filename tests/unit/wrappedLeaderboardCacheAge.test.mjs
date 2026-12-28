import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Adding a block board to the leaderboard cache must not make the whole cache
// look freshly computed, or its 6 hour expiry never fires on a busy site.
// The stand-in database keeps one row and applies computedAt = NOW() only
// when the statement asks for it, as MySQL would.

const row = vi.hoisted(() => ({ current: null }));
const query = vi.hoisted(() => vi.fn());

vi.mock("../../controllers/databaseController.js", () => ({ default: { query } }));

const { readLeaderboardCache, writeLeaderboardCache } = await import(
  "../../controllers/wrappedController.js"
);

const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  row.current = null;
  query.mockReset();
  query.mockImplementation((sql, params, cb) => {
    if (/INSERT INTO wrappedLeaderboardCache/i.test(sql)) {
      const isNew = !row.current;
      const touchesAge = /computedAt\s*=\s*NOW\(\)/i.test(sql);
      row.current = {
        periodYear: params[0],
        data: params[1],
        computedAt: isNew || touchesAge ? new Date() : row.current.computedAt,
      };
      return cb(null, { affectedRows: 1 });
    }
    if (/FROM wrappedLeaderboardCache/i.test(sql)) {
      return cb(null, row.current ? [row.current] : []);
    }
    return cb(new Error(`Unexpected SQL in test: ${sql}`));
  });
});

afterEach(() => vi.useRealTimers());

describe("leaderboard cache age", () => {
  it("a normal write restarts the 6 hour age", async () => {
    await writeLeaderboardCache(2026, { version: 4 });
    vi.advanceTimersByTime(7 * HOUR);
    expect(await readLeaderboardCache(2026)).toBeNull();
    await writeLeaderboardCache(2026, { version: 4, rebuilt: true });
    expect((await readLeaderboardCache(2026)).data.rebuilt).toBe(true);
  });

  it("a keepComputedAt write saves the data but leaves the age alone", async () => {
    await writeLeaderboardCache(2026, { version: 4 });
    vi.advanceTimersByTime(5 * HOUR);
    await writeLeaderboardCache(2026, { version: 4, blocks: { stone: {} } }, { keepComputedAt: true });
    vi.advanceTimersByTime(2 * HOUR);

    // 7 hours after it was computed: expired, even though it was written 2 hours ago.
    expect(await readLeaderboardCache(2026)).toBeNull();
    const anyAge = await readLeaderboardCache(2026, Number.MAX_SAFE_INTEGER);
    expect(anyAge.data.blocks).toEqual({ stone: {} });
  });
});
