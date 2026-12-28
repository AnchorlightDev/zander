/**
 * Webstore review fixes that live in the data layer:
 *  - a subscription ending must not strip a rank the player still holds
 *    through another purchase (ticket 500: Gold monthly plus Diamond permanent)
 *  - a retried renewal must not queue the same invoice's commands twice
 *  - a price change keeps the product's rank restriction and sale window
 *  - opening several checkouts cannot buy past a per-account limit
 *  - the command roll-up cannot overwrite a refund
 *  - saving a rank restriction is all or nothing
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  subscriptions: [], purchases: [], commands: [], rankAccess: [],
  tasks: [], sql: [], fetch: null, tick: null, failRankInsert: false, refundDuringRollup: false,
}));

vi.mock("node-cron", () => ({
  default: { schedule: (_when, fn) => { state.tick = fn; return { start() {} }; } },
}));
vi.mock("node-fetch", () => ({ default: (...args) => state.fetch(...args) }));

vi.mock("../../controllers/databaseController.js", () => {
  const run = async (sql, params = []) => {
    state.sql.push({ sql, params });

    // dropRevokesStillEntitled: what else does this player hold?
    if (sql.includes("FROM webstoreSubscriptions") && sql.includes("UNION")) {
      const [recipient, exceptSub, , exceptPurchase] = params;
      return [
        ...state.subscriptions
          .filter((s) => s.recipient === recipient && ["active", "past_due"].includes(s.status) && s.id !== exceptSub)
          .map((s) => ({ priceId: s.priceId })),
        ...state.purchases
          .filter((p) => p.recipient === recipient && p.purchaseType === "one_time"
            && ["paid", "fulfilled"].includes(p.status) && p.purchaseId !== exceptPurchase)
          .map((p) => ({ priceId: p.itemSlug })),
      ];
    }
    if (sql.includes("FROM webstoreStripeCommands") && sql.includes("action = 'revoke'")) {
      return state.commands.filter((c) => params.includes(c.priceId));
    }

    // Queue
    if (sql.includes("INSERT INTO executorTasks")) {
      state.tasks.push({ command: params[1], metadata: params[3] });
      return { insertId: state.tasks.length };
    }
    if (sql.includes("JOIN executorTasks") && sql.includes("COUNT(*)")) {
      return [{ total: state.tasks.filter((t) => t.metadata.includes(params[1])).length }];
    }

    // Purchases
    if (sql.includes("SELECT DISTINCT cr.purchaseId")) {
      return state.purchases.filter((p) => p.status === "paid").map((p) => ({ purchaseId: p.purchaseId }));
    }
    if (sql.includes("SELECT status FROM webstorePurchases")) {
      return state.purchases.filter((p) => p.purchaseId === params[0]).map((p) => ({ status: p.status }));
    }
    if (sql.includes("SELECT status FROM webstoreCommandRuns")) {
      // A refund lands between the cron's read and its write.
      if (state.refundDuringRollup) state.purchases.find((p) => p.purchaseId === params[0]).status = "refunded";
      return [{ status: "completed" }];
    }
    if (sql.includes("SELECT purchaseId, stripeSessionId")) {
      return state.purchases
        .filter((p) => p.userId === params[0] && params.slice(1).includes(p.itemSlug) && p.status === "pending")
        .map((p) => ({ purchaseId: p.purchaseId, stripeSessionId: p.stripeSessionId }));
    }
    if (/UPDATE webstorePurchases\s+SET status = \?/.test(sql)) {
      const purchase = state.purchases.find((p) => p.purchaseId === params[1]);
      if (purchase && (!sql.includes("AND status = 'paid'") || purchase.status === "paid")) purchase.status = params[0];
      return { affectedRows: 1 };
    }
    if (sql.includes("UPDATE webstorePurchases SET status = 'failed'")) {
      const purchase = state.purchases.find((p) => p.purchaseId === params[0]);
      if (purchase && purchase.status === "pending") purchase.status = "failed";
      return { affectedRows: 1 };
    }

    // Rank restriction
    if (sql.includes("DELETE FROM webstoreItemRankAccess")) {
      state.rankAccess = state.rankAccess.filter((r) => r.stripePriceId !== params[0]);
      return { affectedRows: 1 };
    }
    if (sql.includes("INSERT INTO webstoreItemRankAccess") && sql.includes("VALUES")) {
      if (state.failRankInsert) throw new Error("lock wait timeout");
      for (let i = 0; i < params.length; i += 2) state.rankAccess.push({ stripePriceId: params[i], rankSlug: params[i + 1] });
      return { affectedRows: params.length / 2 };
    }

    return /^\s*SELECT/i.test(sql) ? [] : { insertId: 1, affectedRows: 1 };
  };
  return {
    default: {
      query: (sql, params, cb) => run(sql, params).then((rows) => cb(null, rows), (error) => cb(error)),
    },
    prisma: {},
    // Like the real one: everything inside is undone if the callback throws.
    withPoolTransaction: async (fn) => {
      const before = JSON.stringify(state.rankAccess);
      try {
        return await fn(run);
      } catch (err) {
        state.rankAccess = JSON.parse(before);
        throw err;
      }
    },
  };
});

const store = await import("../../controllers/webstoreController.js");
const { setItemRankAccess } = await import("../../controllers/webstoreItemSettingsController.js");
await import("../../cron/webstoreCommandSyncCron.js");

const gold = { commandTemplate: "lp user {{ username }} parent remove gold", commandType: "minecraft", serverSlug: null };
const goldSubscription = {
  stripeSubscriptionId: "sub_gold", purchaseId: 1, stripePriceId: "price_gold_monthly",
  recipientMinecraftUsername: "Adorielle", purchaserMinecraftUsername: "Adorielle",
};
const queued = () => state.tasks.map((t) => t.command);

beforeEach(() => {
  Object.assign(state, {
    subscriptions: [], purchases: [], commands: [], rankAccess: [], tasks: [], sql: [],
    failRankInsert: false, refundDuringRollup: false,
  });
  state.fetch = vi.fn(async () => ({ ok: true, status: 200 }));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("ending one entitlement keeps what another still grants", () => {
  it("runs the revoke when the player holds nothing else", async () => {
    await store.revokeSubscription(goldSubscription, [gold]);
    expect(queued()).toEqual(["lp user Adorielle parent remove gold"]);
  });

  it("keeps Gold when the same rank was also bought permanently", async () => {
    state.purchases.push({ purchaseId: 9, recipient: "Adorielle", purchaseType: "one_time", status: "fulfilled", itemSlug: "price_gold_permanent" });
    state.commands.push({ priceId: "price_gold_permanent", commandTemplate: "/lp user {{username}} parent remove Gold", commandType: "minecraft", serverSlug: null });
    await store.revokeSubscription(goldSubscription, [gold]);
    expect(queued()).toEqual([]);
  });

  it("still removes Gold when the other purchase is Diamond, and never touches Diamond", async () => {
    state.purchases.push({ purchaseId: 9, recipient: "Adorielle", purchaseType: "one_time", status: "fulfilled", itemSlug: "price_diamond_permanent" });
    state.commands.push({ priceId: "price_diamond_permanent", commandTemplate: "lp user {{ username }} parent remove diamond", commandType: "minecraft", serverSlug: null });
    await store.revokeSubscription(goldSubscription, [gold]);
    expect(queued()).toEqual(["lp user Adorielle parent remove gold"]);
  });

  it("keeps the rank while a second subscription to it is active or past due", async () => {
    state.commands.push({ priceId: "price_gold_yearly", ...gold });
    for (const status of ["active", "past_due"]) {
      state.tasks = [];
      state.subscriptions = [{ id: "sub_other", recipient: "Adorielle", status, priceId: "price_gold_yearly" }];
      await store.revokeSubscription(goldSubscription, [gold]);
      expect(queued()).toEqual([]);
    }
  });

  it("does not count the ending subscription itself, an ended one, a refund or another player", async () => {
    state.commands.push({ priceId: "price_gold_monthly", ...gold }, { priceId: "price_gold_permanent", ...gold });
    state.subscriptions.push(
      { id: "sub_gold", recipient: "Adorielle", status: "active", priceId: "price_gold_monthly" },
      { id: "sub_old", recipient: "Adorielle", status: "cancelled", priceId: "price_gold_monthly" },
    );
    state.purchases.push(
      { purchaseId: 9, recipient: "Adorielle", purchaseType: "one_time", status: "refunded", itemSlug: "price_gold_permanent" },
      { purchaseId: 10, recipient: "Steve", purchaseType: "one_time", status: "fulfilled", itemSlug: "price_gold_permanent" },
    );
    await store.revokeSubscription(goldSubscription, [gold]);
    expect(queued()).toEqual(["lp user Adorielle parent remove gold"]);
  });

  it("asks the database for live subscriptions and unrefunded one-time purchases only", async () => {
    await store.revokeSubscription(goldSubscription, [gold]);
    const lookup = state.sql.find((q) => q.sql.includes("UNION"));
    expect(lookup.sql).toMatch(/status IN \('active', 'past_due'\)/);
    expect(lookup.sql).toMatch(/purchaseType = 'one_time'\s+AND status IN \('paid', 'fulfilled'\)/);
    expect(lookup.params).toEqual(["Adorielle", "sub_gold", "Adorielle", 0]);
  });

  it("drops only the matching command and keeps the rest", async () => {
    state.purchases.push({ purchaseId: 9, recipient: "Adorielle", purchaseType: "one_time", status: "paid", itemSlug: "price_gold_permanent" });
    state.commands.push({ priceId: "price_gold_permanent", ...gold });
    const perk = { commandTemplate: "ee take {{ username }} fox", commandType: "minecraft", serverSlug: "survival" };
    await store.revokeSubscription(goldSubscription, [gold, perk]);
    expect(queued()).toEqual(["ee take Adorielle fox"]);
  });

  it("treats the same command on two different servers as two different things", async () => {
    state.purchases.push({ purchaseId: 9, recipient: "Adorielle", purchaseType: "one_time", status: "paid", itemSlug: "price_other" });
    state.commands.push({ priceId: "price_other", ...gold, serverSlug: "creative" });
    await store.revokeSubscription(goldSubscription, [{ ...gold, serverSlug: "survival" }]);
    expect(queued()).toEqual(["lp user Adorielle parent remove gold"]);
  });

  it("applies to a refunded one-time purchase too, without counting itself", async () => {
    const refunded = {
      purchaseId: 9, itemSlug: "price_gold_permanent", purchaseType: "one_time",
      recipientMinecraftUsername: "Adorielle", purchaserMinecraftUsername: "Adorielle",
    };
    state.purchases.push({ purchaseId: 9, recipient: "Adorielle", purchaseType: "one_time", status: "fulfilled", itemSlug: "price_gold_permanent" });
    state.commands.push({ priceId: "price_gold_permanent", ...gold }, { priceId: "price_gold_monthly", ...gold });
    await store.revokePurchase(refunded, [gold]);
    expect(queued()).toEqual(["lp user Adorielle parent remove gold"]);

    state.tasks = [];
    state.subscriptions.push({ id: "sub_gold", recipient: "Adorielle", status: "active", priceId: "price_gold_monthly" });
    await store.revokePurchase(refunded, [gold]);
    expect(queued()).toEqual([]);
  });
});

describe("subscription renewal", () => {
  const grant = [{ commandTemplate: "crate key give {{ username }} vote 1", commandType: "minecraft" }];

  it("queues an invoice's commands once, however often the webhook is retried", async () => {
    await store.fulfillSubscriptionRenewal(goldSubscription, grant, {}, { invoiceId: "in_1" });
    await store.fulfillSubscriptionRenewal(goldSubscription, grant, {}, { invoiceId: "in_1" });
    expect(queued()).toEqual(["crate key give Adorielle vote 1"]);
  });

  it("queues them again for the next invoice", async () => {
    await store.fulfillSubscriptionRenewal(goldSubscription, grant, {}, { invoiceId: "in_1" });
    await store.fulfillSubscriptionRenewal(goldSubscription, grant, {}, { invoiceId: "in_2" });
    expect(queued()).toHaveLength(2);
  });
});

describe("a price change", () => {
  it("copies the sale window and the rank restriction to the new price", async () => {
    await store.copyPriceConfiguration("price_old", "price_new");
    const settings = state.sql.find((q) => q.sql.includes("INSERT INTO webstoreItemSettings"));
    expect(settings.sql).toMatch(/\(stripePriceId, categoryId, categoryManual, visible, sortOrder, availableFrom, availableUntil\)/);
    expect(settings.sql).toMatch(/SELECT \?, categoryId, categoryManual, visible, sortOrder, availableFrom, availableUntil/);
    const ranks = state.sql.find((q) => q.sql.includes("INSERT INTO webstoreItemRankAccess"));
    expect(ranks.sql).toMatch(/SELECT \?, rankSlug FROM webstoreItemRankAccess WHERE stripePriceId = \?/);
    expect(ranks.params).toEqual(["price_new", "price_old"]);
  });
});

describe("per-account purchase limit with several checkouts open", () => {
  beforeEach(() => {
    state.purchases.push(
      { purchaseId: 1, userId: 4, itemSlug: "price_limited", status: "pending", stripeSessionId: "cs_a" },
      { purchaseId: 2, userId: 4, itemSlug: "price_limited", status: "pending", stripeSessionId: "cs_b" },
      { purchaseId: 3, userId: 5, itemSlug: "price_limited", status: "pending", stripeSessionId: "cs_other_user" },
    );
  });

  it("closes the buyer's earlier checkouts so only the new one can be paid", async () => {
    expect(await store.expireOpenCheckouts(4, "price_limited")).toBe(0);
    expect(state.fetch.mock.calls.map(([url, options]) => `${options.method} ${url}`)).toEqual([
      "POST https://api.stripe.com/v1/checkout/sessions/cs_a/expire",
      "POST https://api.stripe.com/v1/checkout/sessions/cs_b/expire",
    ]);
    expect(state.purchases.map((p) => p.status)).toEqual(["failed", "failed", "pending"]);
  });

  it("counts a checkout Stripe will not close, because it was just paid", async () => {
    state.fetch = vi.fn(async (url) => (url.includes("cs_a") ? { ok: false, status: 400 } : { ok: true, status: 200 }));
    expect(await store.expireOpenCheckouts(4, ["price_limited"])).toBe(1);
    expect(state.purchases.map((p) => p.status)).toEqual(["pending", "failed", "pending"]);
  });

  it("reports a Stripe outage instead of counting it against the buyer", async () => {
    state.fetch = vi.fn(async () => ({ ok: false, status: 503 }));
    await expect(store.expireOpenCheckouts(4, "price_limited")).rejects.toThrow("503");
  });
});

describe("command roll-up", () => {
  it("marks a paid purchase fulfilled once its commands finish", async () => {
    state.purchases.push({ purchaseId: 7, status: "paid" });
    await state.tick();
    expect(state.purchases[0].status).toBe("fulfilled");
  });

  it("does not overwrite a refund that lands while it is working", async () => {
    state.purchases.push({ purchaseId: 7, status: "paid" });
    state.refundDuringRollup = true;
    await state.tick();
    expect(state.purchases[0].status).toBe("refunded");
  });
});

describe("saving a rank restriction", () => {
  it("replaces the list of ranks", async () => {
    state.rankAccess.push({ stripePriceId: "price_1", rankSlug: "gold" });
    await setItemRankAccess("price_1", ["Diamond", "emerald"]);
    expect(state.rankAccess.map((r) => r.rankSlug)).toEqual(["diamond", "emerald"]);
  });

  it("keeps the old restriction when the save fails half way", async () => {
    state.rankAccess.push({ stripePriceId: "price_1", rankSlug: "gold" });
    state.failRankInsert = true;
    await expect(setItemRankAccess("price_1", ["diamond"])).rejects.toThrow("lock wait timeout");
    expect(state.rankAccess).toEqual([{ stripePriceId: "price_1", rankSlug: "gold" }]);
  });
});
