import { beforeEach, describe, expect, it, vi } from "vitest";

// The Wrapped music upload must look at the file itself. The content type is
// whatever the browser says, so it cannot stand in for that check.

const state = vi.hoisted(() => ({ uploaded: [], savedUrl: null }));

vi.mock("../../api/common.js", () => ({ hasPermission: vi.fn(async () => true) }));
vi.mock("../../admin/adminHelpers.js", () => ({ adminViewData: vi.fn(async () => ({})) }));
vi.mock("../../controllers/announcementController.js", () => ({ getWebAnnouncement: vi.fn(async () => null) }));
vi.mock("../../controllers/userController.js", () => ({ UserGetter: class {} }));
vi.mock("../../controllers/databaseController.js", () => ({ default: { query: vi.fn() } }));
vi.mock("../../controllers/wrappedController.js", () => ({
  getWrappedSettings: vi.fn(async () => ({})),
  saveWrappedSettings: vi.fn(),
  setWrappedMusicUrl: vi.fn(async (url) => { state.savedUrl = url; }),
  listWrappedRuns: vi.fn(async () => []),
  getUserProfileRow: vi.fn(async () => null),
}));
vi.mock("../../services/cloudinaryService.js", () => ({
  isCloudinaryConfigured: () => true,
  uploadAudio: vi.fn(async (buffer) => { state.uploaded.push(buffer); return { url: "https://cdn.test/track.mp3" }; }),
}));
vi.mock("../../lib/rateLimiter.mjs", () => ({ checkRateLimit: () => true }));
vi.mock("../../services/wrapped/wrappedService.js", () => ({
  getConfiguredWrappedPeriod: vi.fn(),
  buildWrappedPreview: vi.fn(),
  resolveWrappedPeriod: vi.fn(),
  getOrBuildWrapped: vi.fn(),
  rebuildWrappedLeaderboard: vi.fn(),
}));
vi.mock("../../lib/wrapped/card.js", () => ({ renderWrappedCard: vi.fn() }));
vi.mock("../../lib/wrapped/slides.js", () => ({ buildWrappedSlides: vi.fn() }));
vi.mock("../../lib/wrapped/demoPayload.js", () => ({ buildDemoWrappedPayload: vi.fn() }));
vi.mock("../../lib/wrapped/slideCard.js", () => ({ renderWrappedSlideCard: vi.fn() }));
vi.mock("../../services/wrapped/minemonitorClient.js", () => ({ diagnoseMineMonitor: vi.fn() }));
vi.mock("../../lib/wrapped/pageAssets.js", () => ({
  pickGlobalBackground: vi.fn(),
  pickGlobalBackgrounds: vi.fn(),
  musicUrl: vi.fn(),
  logoDataUri: vi.fn(),
  avatarDataUri: vi.fn(),
  resolveAvatarUrl: vi.fn(),
  globalBackgroundDataUri: vi.fn(),
}));

const { default: dashboardWrappedRoute } = await import("../../routes/dashboard/wrapped.js");

const routes = {};
const register = (path, handler) => { routes[path] = handler; };
dashboardWrappedRoute({ get: register, post: register, view: vi.fn() }, {}, {}, {});

async function upload(mimetype, buffer) {
  const file = {
    truncated: false,
    resume() {},
    async *[Symbol.asyncIterator]() { yield buffer; },
  };
  let location;
  const res = { redirect(url) { location = url; return this; } };
  await routes["/dashboard/wrapped/music"]({ file: async () => ({ mimetype, file }), log: {} }, res);
  return location;
}

const mp3 = () => Buffer.concat([Buffer.from("ID3"), Buffer.alloc(61)]);
const html = () => Buffer.from("<!doctype html><script>alert(1)</script>".padEnd(64, " "));

beforeEach(() => {
  state.uploaded = [];
  state.savedUrl = null;
});

describe("Wrapped music upload", () => {
  it("refuses a file that is not audio even when it is sent as audio/mpeg", async () => {
    const location = await upload("audio/mpeg", html());
    expect(location).toMatch(/error=/);
    expect(state.uploaded).toHaveLength(0);
    expect(state.savedUrl).toBeNull();
  });

  it("accepts real audio sent as audio/mpeg", async () => {
    expect(await upload("audio/mpeg", mp3())).toBe("/dashboard/wrapped?saved=1");
    expect(state.uploaded).toHaveLength(1);
    expect(state.savedUrl).toBe("https://cdn.test/track.mp3");
  });

  it("accepts real audio when the browser sends a generic content type", async () => {
    expect(await upload("application/octet-stream", mp3())).toBe("/dashboard/wrapped?saved=1");
    expect(state.uploaded).toHaveLength(1);
  });

  it("refuses a non-audio file sent with a generic content type", async () => {
    expect(await upload("application/octet-stream", html())).toMatch(/error=/);
    expect(state.uploaded).toHaveLength(0);
  });
});
