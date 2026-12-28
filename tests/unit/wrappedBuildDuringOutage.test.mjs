import { beforeEach, describe, expect, it, vi } from "vitest";

// A Wrapped is frozen once saved, so one built while MineMonitor is briefly
// down must not be saved, and a half-filled leaderboard must not be cached.

const state = vi.hoisted(() => ({
  statsOutage: false,
  stats: null,
  leaderboardOutage: false,
  leaderboard: [],
  blockBoard: null,
  cache: null,
  saved: [],
  cacheWrites: [],
}));

vi.mock("../../services/wrapped/minemonitorClient.js", () => ({
  isMineMonitorConfigured: () => true,
  fetchWrappedStats: vi.fn(async (uuid, start, end, opts) => {
    if (state.statsOutage) {
      if (opts?.outage) opts.outage.hit = true;
      return null;
    }
    return state.stats;
  }),
  fetchWrappedLeaderboard: vi.fn(async (stat, start, end, opts) => {
    if (state.leaderboardOutage && stat === "voiceSeconds") {
      if (opts?.outage) opts.outage.hit = true;
      return null;
    }
    return state.leaderboard;
  }),
  fetchBlockLeaderboard: vi.fn(async () => state.blockBoard),
  fetchWrappedBuddiesIngame: vi.fn(async () => null),
}));

vi.mock("../../controllers/wrappedController.js", () => ({
  generateShareId: () => "share-id",
  getZanderStatsForUser: vi.fn(async () => ({
    playtimeSeconds: 3600,
    sessions: 2,
    avgSessionSeconds: 1800,
    firstSeen: null,
    tenureDays: 1,
    mostActiveDay: null,
    mostActiveMonth: null,
  })),
  getZanderLeaderboardRaw: vi.fn(async () => new Map([[7, { playtimeSeconds: 3600, sessions: 2 }]])),
  getLinkedUsers: vi.fn(async () => [{ userId: 7, username: "Steve", uuid: "uuid-7", discordId: "d7" }]),
  getWrappedRun: vi.fn(async () => null),
  getWrappedRunByShareId: vi.fn(async () => null),
  upsertWrappedRun: vi.fn(async (run) => { state.saved.push(run); return run; }),
  hasWrappedRun: vi.fn(async () => false),
  markWrappedViewed: vi.fn(async () => {}),
  readLeaderboardCache: vi.fn(async () => state.cache),
  writeLeaderboardCache: vi.fn(async (year, data, opts) => { state.cacheWrites.push({ year, data, opts }); }),
  getWrappedSettings: vi.fn(async () => ({})),
  getUserProfileRow: vi.fn(async () => null),
}));

vi.mock("../../lib/wrapped/pageAssets.js", () => ({
  resolveAvatarUrl: vi.fn(async () => null),
}));

const { buildWrappedPayload, buildWrappedPreview, rebuildWrappedLeaderboard } = await import(
  "../../services/wrapped/wrappedService.js"
);

const USER = { userId: 7, username: "Steve", uuid: "uuid-7" };
const PERIOD = {
  year: 2026,
  label: "2026",
  start: "2026-01-01T00:00:00.000Z",
  end: "2026-12-31T00:00:00.000Z",
};
const GOOD_STATS = { discordLinked: true, discordMessages: 12, discordReactions: 3, voiceSeconds: 600 };

beforeEach(() => {
  vi.clearAllMocks();
  state.statsOutage = false;
  state.stats = GOOD_STATS;
  state.leaderboardOutage = false;
  state.leaderboard = [{ discordUserId: "d7", minecraftUuid: null, value: 12 }];
  state.blockBoard = null;
  state.cache = null;
  state.saved = [];
  state.cacheWrites = [];
});

describe("building a Wrapped while MineMonitor is down", () => {
  it("saves the run and caches the leaderboard when MineMonitor answers", async () => {
    const run = await buildWrappedPayload(USER, { period: PERIOD });
    expect(state.saved).toHaveLength(1);
    expect(run.payload.minemonitorAvailable).toBe(true);
    expect(state.cacheWrites).toHaveLength(1);
  });

  it("does not save a run when the player's stats could not be fetched", async () => {
    state.statsOutage = true;
    await expect(buildWrappedPayload(USER, { period: PERIOD })).rejects.toThrow(/MineMonitor/);
    expect(state.saved).toHaveLength(0);
  });

  it("does not overwrite a saved run on a forced rebuild either", async () => {
    state.statsOutage = true;
    await expect(buildWrappedPayload(USER, { period: PERIOD, force: true })).rejects.toThrow(/MineMonitor/);
    expect(state.saved).toHaveLength(0);
  });

  it("still saves when MineMonitor simply has nothing for the player", async () => {
    state.stats = null; // for example a 404: not reported as an outage
    const run = await buildWrappedPayload(USER, { period: PERIOD });
    expect(state.saved).toHaveLength(1);
    expect(run.payload.minemonitorAvailable).toBe(false);
  });

  it("does not cache a leaderboard with a missing board, and does not save the run", async () => {
    state.leaderboardOutage = true;
    await expect(buildWrappedPayload(USER, { period: PERIOD })).rejects.toThrow(/MineMonitor/);
    expect(state.cacheWrites).toHaveLength(0);
    expect(state.saved).toHaveLength(0);
  });

  it("reports a failed leaderboard rebuild instead of claiming it was saved", async () => {
    state.leaderboardOutage = true;
    await expect(rebuildWrappedLeaderboard(PERIOD)).rejects.toThrow(/MineMonitor/);
    expect(state.cacheWrites).toHaveLength(0);
  });

  it("still builds an unsaved preview during an outage", async () => {
    state.statsOutage = true;
    state.leaderboardOutage = true;
    const payload = await buildWrappedPreview(USER, { period: PERIOD });
    expect(payload.user.username).toBe("Steve");
    expect(state.saved).toHaveLength(0);
  });
});

describe("caching a block board", () => {
  it("adds the board without restarting the leaderboard cache's age", async () => {
    state.stats = { ...GOOD_STATS, minecraftStats: { topBlock: { block: "minecraft:stone", count: 50 } } };
    state.blockBoard = {
      blockId: "minecraft:stone",
      total: 1,
      excludedNoBaseline: 0,
      rows: [{ rank: 1, uuid: "uuid-7", name: "Steve", value: 50 }],
    };
    state.cache = {
      computedAt: new Date(),
      data: {
        version: 4,
        playtime: [], sessions: [], discordMessages: [], discordReactions: [], voiceMinutes: [],
        reputationMinecraft: [], reputationDiscord: [], shopPurchases: [],
        names: {}, uuids: {}, avatars: {},
      },
    };
    const run = await buildWrappedPayload(USER, { period: PERIOD });
    expect(run.payload.stats.topBlockBoard.rows).toHaveLength(1);
    expect(state.cacheWrites).toHaveLength(1);
    expect(state.cacheWrites[0].data.blocks["minecraft:stone"]).toBeTruthy();
    expect(state.cacheWrites[0].opts).toEqual({ keepComputedAt: true });
  });
});
