import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The MineMonitor client tells its caller when a failure looks temporary
// (timeout, network error, 5xx, 429), so a Wrapped is not saved without its
// MineMonitor half. A lasting answer such as 404 is not reported that way.

process.env.MINEMONITOR_BASE_URL = "http://minemonitor.test";
process.env.MINEMONITOR_CONNECTION_TOKEN = "test-token";

const { fetchWrappedStats, fetchWrappedLeaderboard } = await import(
  "../../services/wrapped/minemonitorClient.js"
);

const START = new Date("2026-01-01T00:00:00Z");
const END = new Date("2026-12-31T00:00:00Z");
const UUID = "12345678-1234-1234-1234-1234567890ab";

function respond(status, body = {}) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe("MineMonitor client outage reporting", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([500, 502, 503, 429])("stats: HTTP %s is reported as an outage", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(status)));
    const outage = { hit: false };
    expect(await fetchWrappedStats(UUID, START, END, { outage })).toBeNull();
    expect(outage.hit).toBe(true);
  });

  it("stats: a network error or timeout is reported as an outage", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("aborted"); }));
    const outage = { hit: false };
    expect(await fetchWrappedStats(UUID, START, END, { outage })).toBeNull();
    expect(outage.hit).toBe(true);
  });

  it("stats: HTTP 404 is not an outage", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(404)));
    const outage = { hit: false };
    expect(await fetchWrappedStats(UUID, START, END, { outage })).toBeNull();
    expect(outage.hit).toBe(false);
  });

  it("stats: a good answer is not an outage", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(200, { discordMessages: 5 })));
    const outage = { hit: false };
    const stats = await fetchWrappedStats(UUID, START, END, { outage });
    expect(stats.discordMessages).toBe(5);
    expect(outage.hit).toBe(false);
  });

  it("stats: still returns null with no outage object passed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(503)));
    expect(await fetchWrappedStats(UUID, START, END)).toBeNull();
  });

  it("leaderboard: HTTP 503 and network errors are reported, 404 is not", async () => {
    const down = { hit: false };
    vi.stubGlobal("fetch", vi.fn(async () => respond(503)));
    expect(await fetchWrappedLeaderboard("messages", START, END, { outage: down })).toBeNull();
    expect(down.hit).toBe(true);

    const broken = { hit: false };
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("socket hang up"); }));
    expect(await fetchWrappedLeaderboard("messages", START, END, { outage: broken })).toBeNull();
    expect(broken.hit).toBe(true);

    const missing = { hit: false };
    vi.stubGlobal("fetch", vi.fn(async () => respond(404)));
    expect(await fetchWrappedLeaderboard("messages", START, END, { outage: missing })).toBeNull();
    expect(missing.hit).toBe(false);
  });
});
