import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Regression: a purchase stayed "Processing" on the buyer's purchase history
 * for good, although its rank had been given.
 *
 * The sync job marked a purchase fulfilled only if one of its commands was
 * still waiting. A purchase whose commands had all finished was never looked at
 * again, so it kept the status "paid". Only purchases with a Discord role held
 * back for an unlinked account were ever marked fulfilled.
 */

// A small stand-in for the three tables the sync job reads and writes.
const tables = { purchases: [], runs: [], tasks: [] };

function taskOf(run) {
  return tables.tasks.find((task) => task.executorTaskId === run.executorTaskId);
}

/** Answer the job's queries from the tables above. */
function answer(sql, params) {
  const text = sql.replace(/\s+/g, " ").trim();

  // Runs whose server task has moved on.
  if (text.includes("JOIN executorTasks")) {
    return tables.runs
      .filter((run) => ["queued", "processing"].includes(run.status) && taskOf(run))
      .filter((run) => {
        const task = taskOf(run).status;
        return ["completed", "failed"].includes(task) || (task === "processing" && run.status !== "processing");
      })
      .map((run) => ({ ...run, taskStatus: taskOf(run).status, taskResult: null }));
  }

  // Which purchases to look at. Both the old and the new way of choosing are
  // answered truthfully, so this test fails against the old query.
  if (text.startsWith("SELECT DISTINCT")) {
    const ids = [...new Set(tables.runs.map((run) => run.purchaseId))];
    if (text.includes("p.status = 'paid'")) {
      return ids
        .filter((id) => tables.purchases.find((p) => p.purchaseId === id)?.status === "paid")
        .map((purchaseId) => ({ purchaseId }));
    }
    if (text.includes("status IN ('queued', 'processing', 'deferred')")) {
      const waiting = tables.runs.filter((run) => ["queued", "processing", "deferred"].includes(run.status));
      return [...new Set(waiting.map((run) => run.purchaseId))].map((purchaseId) => ({ purchaseId }));
    }
    throw new Error(`Query not covered by this test: ${text}`);
  }

  if (text.startsWith("SELECT status FROM webstorePurchases")) {
    return tables.purchases.filter((p) => p.purchaseId === params[0]).map((p) => ({ status: p.status }));
  }
  if (text.startsWith("SELECT status FROM webstoreCommandRuns")) {
    return tables.runs.filter((run) => run.purchaseId === params[0]).map((run) => ({ status: run.status }));
  }

  if (text.startsWith("UPDATE webstoreCommandRuns SET status = ?")) {
    tables.runs.find((run) => run.commandRunId === params[2]).status = params[0];
    return {};
  }
  if (text.startsWith("UPDATE webstoreCommandRuns SET attempts")) {
    tables.runs.find((run) => run.commandRunId === params[1]).attempts += 1;
    return {};
  }
  if (text.startsWith("UPDATE executorTasks")) {
    tables.tasks.find((task) => task.executorTaskId === params[0]).status = "pending";
    return {};
  }
  if (text.startsWith("UPDATE webstorePurchases SET status = ?")) {
    tables.purchases.find((p) => p.purchaseId === params[1]).status = params[0];
    return {};
  }

  throw new Error(`Query not covered by this test: ${text}`);
}

vi.mock("node-cron", () => ({
  default: { schedule: vi.fn((_, cb) => ({ start: vi.fn(), callback: cb })) },
}));

vi.mock("../../controllers/databaseController.js", () => ({
  default: {
    query: (sql, params, done) => {
      let rows;
      try {
        rows = answer(sql, params);
      } catch (error) {
        return done(error);
      }
      return done(null, rows);
    },
  },
  withPoolTransaction: vi.fn(),
  prisma: {},
}));

let nextId = 1;

/** Add a purchase with its commands. A command's task is the server's side of it. */
function purchase(purchaseId, status, commands) {
  tables.purchases.push({ purchaseId, status });
  for (const command of commands) {
    const id = nextId++;
    // A Discord role is given straight away and has no server task.
    const executorTaskId = command.task ? id : null;
    if (command.task) tables.tasks.push({ executorTaskId, status: command.task });
    tables.runs.push({
      commandRunId: id,
      purchaseId,
      executorTaskId,
      status: command.run,
      attempts: command.attempts || 0,
    });
  }
}

const statusOf = (purchaseId) => tables.purchases.find((p) => p.purchaseId === purchaseId).status;

describe("webstore purchase status after its commands run", () => {
  let runSync;
  let errors;

  beforeEach(async () => {
    tables.purchases = [];
    tables.runs = [];
    tables.tasks = [];
    errors = vi.spyOn(console, "error").mockImplementation(() => {});

    if (!runSync) {
      const cron = (await import("node-cron")).default;
      await import("../../cron/webstoreCommandSyncCron.js");
      runSync = cron.schedule.mock.results[0].value.callback;
    }
  });

  it("marks a purchase fulfilled when its last command finishes", async () => {
    // The buyer has Discord linked, so the role was given at once and only
    // the rank command waited for the server.
    purchase(93, "paid", [
      { run: "queued", task: "completed" },
      { run: "completed" },
    ]);

    await runSync();

    expect(statusOf(93)).toBe("fulfilled");
    expect(errors).not.toHaveBeenCalled();
  });

  it("marks an older purchase fulfilled whose commands had already finished", async () => {
    purchase(86, "paid", [
      { run: "completed", task: "completed" },
      { run: "completed" },
    ]);

    await runSync();

    expect(statusOf(86)).toBe("fulfilled");
  });

  it("still marks a purchase fulfilled when its Discord role waits for a linked account", async () => {
    purchase(92, "paid", [
      { run: "queued", task: "completed" },
      { run: "deferred" },
    ]);

    await runSync();

    expect(statusOf(92)).toBe("fulfilled");
  });

  it("leaves a purchase as paid while a command still waits for its server", async () => {
    purchase(70, "paid", [
      { run: "queued", task: "pending" },
      { run: "completed" },
    ]);

    await runSync();

    expect(statusOf(70)).toBe("paid");
  });

  it("marks a purchase failed when a command has failed for the last time", async () => {
    purchase(71, "paid", [
      { run: "queued", task: "failed", attempts: 2 },
      { run: "completed" },
    ]);

    await runSync();

    expect(statusOf(71)).toBe("failed");
  });

  it("tries a failed command again before giving up on the purchase", async () => {
    purchase(72, "paid", [{ run: "queued", task: "failed", attempts: 0 }]);

    await runSync();

    expect(statusOf(72)).toBe("paid");
    expect(tables.tasks[0].status).toBe("pending");
  });

  it("does not change a refunded purchase", async () => {
    purchase(60, "refunded", [{ run: "completed", task: "completed" }]);

    await runSync();

    expect(statusOf(60)).toBe("refunded");
  });
});
