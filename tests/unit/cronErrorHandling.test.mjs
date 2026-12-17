import { describe, it, expect, vi } from "vitest";

/**
 * Regression: linkedRoleSyncCron and webstoreCommandSyncCron lacked try-catch
 * in their cron callbacks. An unhandled rejection from the async function could
 * crash the process or skip subsequent work.
 */

vi.mock("node-cron", () => ({
  default: { schedule: vi.fn((_, cb) => ({ start: vi.fn(), callback: cb })) },
}));

vi.mock("../../lib/discord/linkedRoleSync.mjs", () => ({
  reconcileLinkedRoles: vi.fn(),
}));

vi.mock("../../controllers/databaseController.js", () => ({
  default: { query: vi.fn() },
  prisma: {
    webstorePurchases: {
      findMany: vi.fn().mockRejectedValue(new Error("db down")),
    },
    webstoreCommandRuns: {
      findMany: vi.fn().mockRejectedValue(new Error("db down")),
    },
  },
}));

vi.mock("../../controllers/discordController.js", () => ({
  client: { guilds: { cache: new Map() } },
}));

vi.mock("../../controllers/emailController.js", () => ({
  sendMail: vi.fn(),
}));

describe("Cron error handling", () => {
  it("linkedRoleSyncCron catches thrown errors", async () => {
    const { reconcileLinkedRoles } = await import(
      "../../lib/discord/linkedRoleSync.mjs"
    );
    reconcileLinkedRoles.mockRejectedValueOnce(new Error("boom"));
    const cron = (await import("node-cron")).default;

    await import("../../cron/linkedRoleSyncCron.js");

    const task = cron.schedule.mock.results[0]?.value;
    expect(task).toBeDefined();
    await expect(task.callback()).resolves.toBeUndefined();
  });

  it("webstoreCommandSyncCron catches thrown errors", async () => {
    vi.resetModules();

    const cron = (await import("node-cron")).default;
    await import("../../cron/webstoreCommandSyncCron.js");

    const task = cron.schedule.mock.results[0]?.value;
    expect(task).toBeDefined();
    await expect(task.callback()).resolves.toBeUndefined();
  });
});
