/**
 * Tests have no database. If loading the database code tried to connect, the
 * error would be logged after a quick test file had finished, which fails the
 * whole run now and then.
 */
import { afterEach, expect, it, vi } from "vitest";

const pools = [];
vi.mock("mysql2", () => ({
  default: {
    createPool: () => {
      const pool = { getConnection: vi.fn(), on: vi.fn() };
      pools.push(pool);
      return pool;
    },
  },
}));

async function loadDatabaseCode() {
  pools.length = 0;
  vi.resetModules();
  vi.useFakeTimers(); // the health check timer must not outlive the test
  await import("../../controllers/databaseController.js");
  return pools.map((pool) => pool.getConnection.mock.calls.length);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("does not try to connect while tests run", async () => {
  expect(process.env.DB_STARTUP_CHECKS).toBe("off");
  expect(await loadDatabaseCode()).toEqual([0, 0, 0, 0]);
  vi.advanceTimersByTime(60_000);
  expect(pools[0].getConnection).not.toHaveBeenCalled();
});

it("checks every database at start-up otherwise", async () => {
  vi.stubEnv("DB_STARTUP_CHECKS", "");
  expect(await loadDatabaseCode()).toEqual([1, 1, 1, 1]);
  vi.advanceTimersByTime(10_000);
  expect(pools[0].getConnection).toHaveBeenCalledTimes(2);
});
