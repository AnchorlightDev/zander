import { describe, it, expect, vi, beforeEach } from "vitest";

// Ticket 500: a Bedrock player (".Adorielle") paid for Diamond and the grant
// command ran, but the rank never arrived. The command addressed her by name,
// and LuckPerms refuses a name with a leading dot unless every server has
// allow-invalid-usernames switched on. A UUID is accepted everywhere, so
// LuckPerms commands are now addressed by the recipient's UUID.

const state = vi.hoisted(() => ({ uuid: null, lookupFails: false, tasks: [] }));

vi.mock("../../controllers/databaseController.js", () => {
  const run = async (sql, params = []) => {
    if (sql.includes("FROM users")) {
      if (state.lookupFails) throw new Error("database is down");
      return state.uuid ? [{ uuid: state.uuid }] : [];
    }
    if (sql.includes("INSERT INTO executorTasks")) {
      state.tasks.push({ slug: params[0], command: params[1], metadata: JSON.parse(params[3]) });
      return { insertId: state.tasks.length };
    }
    return { insertId: 1 };
  };
  return {
    default: {
      query: (sql, params, cb) => run(sql, params).then((rows) => cb(null, rows), (error) => cb(error)),
    },
    prisma: {},
    withPoolTransaction: (fn) => fn(run),
  };
});

const { enqueueCommands } = await import("../../controllers/webstoreController.js");

const BEDROCK_UUID = "00000000-0000-0000-0009-01f6c8b44946";

function enqueue(commandTemplate, username = ".Adorielle") {
  return enqueueCommands({
    purchaseId: 79,
    action: "grant",
    commands: [{ commandTemplate, commandType: "minecraft" }],
    metadata: { username, purchaseId: 79 },
  });
}

describe("webstore LuckPerms commands use the recipient's UUID", () => {
  beforeEach(() => {
    state.uuid = BEDROCK_UUID;
    state.lookupFails = false;
    state.tasks = [];
  });

  it("addresses a Bedrock player by UUID in a rank grant", async () => {
    await enqueue("lp user {{ username }} parent add diamond");
    expect(state.tasks[0].command).toBe(`lp user ${BEDROCK_UUID} parent add diamond`);
  });

  it("does the same for a Java player and for a revoke", async () => {
    state.uuid = "213f091e-cd0d-4b25-8bb1-132ea244958f";
    await enqueue("/lp user {{username}} parent remove gold", "Steve");
    expect(state.tasks[0].command).toBe("/lp user 213f091e-cd0d-4b25-8bb1-132ea244958f parent remove gold");
  });

  it("leaves the name alone in commands that are not LuckPerms user commands", async () => {
    await enqueue("ee give {{ username }} fox");
    expect(state.tasks[0].command).toBe("ee give .Adorielle fox");
  });

  it("offers {{ uuid }} as a placeholder for any command", async () => {
    await enqueue("say {{ username }} is {{ uuid }}");
    expect(state.tasks[0].command).toBe(`say .Adorielle is ${BEDROCK_UUID}`);
  });

  it("falls back to the name when the player has no account row", async () => {
    state.uuid = null;
    await enqueue("lp user {{ username }} parent add diamond");
    expect(state.tasks[0].command).toBe("lp user .Adorielle parent add diamond");
  });

  it("still queues the grant by name when the UUID lookup fails", async () => {
    state.lookupFails = true;
    await enqueue("lp user {{ username }} parent add diamond");
    expect(state.tasks[0].command).toBe("lp user .Adorielle parent add diamond");
  });

  it("ignores a stored value that is not a UUID", async () => {
    state.uuid = "not a uuid; op me";
    await enqueue("lp user {{ username }} parent add diamond");
    expect(state.tasks[0].command).toBe("lp user .Adorielle parent add diamond");
  });
});
