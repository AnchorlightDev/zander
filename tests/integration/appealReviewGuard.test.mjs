import { describe, it, expect, vi, beforeEach } from "vitest";

// A tiny stand-in for the two tables reviewAppeal writes to. It honours the
// WHERE conditions the statements carry, so a missing guard shows up as a
// changed row.
const state = vi.hoisted(() => ({ appeal: null, punishment: null, inTransaction: 0, writesOutsideTransaction: 0 }));

vi.mock("../../controllers/databaseController.js", () => {
  const run = (sql, params) => {
    const isWrite = /^\s*UPDATE/.test(sql);
    if (isWrite && !state.inTransaction) state.writesOutsideTransaction += 1;

    if (/UPDATE discord_punishment_appeals/.test(sql)) {
      const id = params[params.length - 1];
      if (!state.appeal || state.appeal.id !== id) return { affectedRows: 0 };
      if (/status = 'PENDING'/.test(sql) && state.appeal.status !== "PENDING") return { affectedRows: 0 };
      state.appeal.status = params[0];
      return { affectedRows: 1 };
    }
    if (/UPDATE discord_punishments/.test(sql)) {
      const next = sql.match(/SET status = '([A-Z_]+)'/)[1];
      const notIn = sql.match(/status NOT IN \(([^)]*)\)/);
      if (notIn && notIn[1].includes(`'${state.punishment.status}'`)) return { affectedRows: 0 };
      const only = sql.match(/AND status = '([A-Z_]+)'/);
      if (only && only[1] !== state.punishment.status) return { affectedRows: 0 };
      state.punishment.status = next;
      return { affectedRows: 1 };
    }
    if (/FROM discord_punishment_appeals/.test(sql)) {
      return state.appeal && state.appeal.id === params[0] ? [{ ...state.appeal }] : [];
    }
    return [];
  };
  return {
    default: { query: (sql, params, cb) => cb(null, run(sql, params)) },
    withPoolTransaction: async (fn) => {
      state.inTransaction += 1;
      try {
        return await fn(async (sql, params = []) => run(sql, params));
      } finally {
        state.inTransaction -= 1;
      }
    },
  };
});
vi.mock("../../controllers/userController.js", () => ({ UserGetter: class {} }));
vi.mock("../../api/common.js", () => ({
  required: (body, key) => body?.[key],
  optional: (body, key) => body?.[key] ?? null,
}));

const { reviewAppeal } = await import("../../controllers/discordPunishmentController.js");
const { default: discordPunishmentsApiRoute } = await import("../../api/routes/discordPunishments.js");

const routes = {};
discordPunishmentsApiRoute({ get: () => {}, post: (p, h) => { routes[p] = h; } }, {}, {}, {}, {});

async function review(body) {
  const res = {
    sent: false,
    payload: null,
    status() { return this; },
    send(payload) { this.payload = payload; this.sent = true; return this; },
  };
  await routes["/api/discord-punishments/appeal/review"]({ body }, res);
  return res.payload;
}

beforeEach(() => {
  state.appeal = { id: 4, status: "PENDING", punishment_id: 9 };
  state.punishment = { id: 9, status: "APPEAL_PENDING" };
  state.inTransaction = 0;
  state.writesOutsideTransaction = 0;
});

describe("reviewing a Discord punishment appeal", () => {
  it("approves a pending appeal and lifts the punishment, in one transaction", async () => {
    const result = await review({ appealId: "4", status: "APPROVED", reviewerDiscordUserId: "1" });
    expect(result.success).toBe(true);
    expect(state.appeal.status).toBe("APPROVED");
    expect(state.punishment.status).toBe("APPEALED");
    expect(state.writesOutsideTransaction).toBe(0);
  });

  it("rejects a pending appeal", async () => {
    const result = await review({ appealId: "4", status: "REJECTED", reviewerDiscordUserId: "1" });
    expect(result.success).toBe(true);
    expect(state.appeal.status).toBe("REJECTED");
    expect(state.punishment.status).toBe("APPEAL_REJECTED");
  });

  it("will not review an appeal that was already decided", async () => {
    state.appeal.status = "REJECTED";
    state.punishment.status = "APPEAL_REJECTED";
    const result = await review({ appealId: "4", status: "APPROVED", reviewerDiscordUserId: "1" });
    expect(result.success).toBe(false);
    expect(state.appeal.status).toBe("REJECTED");
    expect(state.punishment.status).toBe("APPEAL_REJECTED");
  });

  it("says so when the appeal does not exist", async () => {
    const result = await review({ appealId: "999", status: "APPROVED", reviewerDiscordUserId: "1" });
    expect(result.success).toBe(false);
    expect(state.punishment.status).toBe("APPEAL_PENDING");
  });

  it("does not mark an expired punishment as lifted on appeal", async () => {
    state.punishment.status = "EXPIRED";
    expect(await reviewAppeal({ appealId: 4, status: "APPROVED", reviewerDiscordUserId: "1" })).toBe(true);
    expect(state.appeal.status).toBe("APPROVED");
    expect(state.punishment.status).toBe("EXPIRED");
  });
});
