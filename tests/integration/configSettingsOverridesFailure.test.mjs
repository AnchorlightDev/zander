import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

// The imported base (legacy.config) loads, then the overrides query fails
// once. The site falls back to defaults, and the sync loop must reload the
// base from the database rather than staying on defaults until a restart.
const rows = new Map();
let failFindMany = 0;

vi.mock("../../controllers/databaseController.js", () => ({
  prisma: {
    siteSettings: {
      findUnique: vi.fn(async ({ where }) => rows.get(where.settingKey) ?? null),
      findMany: vi.fn(async ({ where }) => {
        if (failFindMany > 0) {
          failFindMany -= 1;
          throw new Error("read ECONNRESET");
        }
        const prefix = where.settingKey.startsWith;
        return [...rows.values()].filter((r) => r.settingKey.startsWith(prefix));
      }),
      upsert: vi.fn(),
      aggregate: vi.fn(async () => ({ _max: { updatedAt: null } })),
    },
  },
}));

let dir;
let cwd;

beforeEach(async () => {
  rows.clear();
  failFindMany = 0;
  vi.resetModules();
  const { createRequire } = await import("module");
  const require = createRequire(import.meta.url);
  for (const key of Object.keys(require.cache)) {
    if (/[\\/]lib[\\/]config[\\/][^\\/]+\.cjs$/.test(key)) delete require.cache[key];
  }
  cwd = process.cwd();
  dir = mkdtempSync(join(tmpdir(), "zander-settings-"));
  process.chdir(dir);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
});

describe("boot when the overrides query fails after the base loaded", () => {
  it("reloads the imported base on the next sync instead of staying on defaults", async () => {
    rows.set("legacy.config", {
      settingKey: "legacy.config",
      settingValue: { siteConfiguration: { siteName: "Imported Site" } },
      updatedAt: new Date(),
    });
    failFindMany = 2; // both override queries of the boot load

    const controller = await import("../../controllers/configSettingsController.js");
    const { createRequire } = await import("module");
    const require = createRequire(import.meta.url);
    const config = require("../../lib/config/config.cjs");

    await controller.applyConfigOverrides();
    expect(config.siteConfiguration.siteName).not.toBe("Imported Site");
    expect(controller.isSettingsLoaded()).toBe(false);

    controller.startConfigSync();
    await vi.advanceTimersByTimeAsync(61_000);

    expect(config.siteConfiguration.siteName).toBe("Imported Site");
    expect(controller.isSettingsLoaded()).toBe(true);
  });
});
