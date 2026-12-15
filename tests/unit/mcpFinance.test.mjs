import { describe, it, expect, vi } from "vitest";

const mockAccounts = [
  {
    accountId: 1,
    name: "Main Account",
    accountType: "bank",
    currency: "AUD",
    ledgerBalanceCents: 150075,
    recordedBalanceCents: 150000,
    varianceCents: 75,
  },
  {
    accountId: 2,
    name: "Petty Cash",
    accountType: "cash",
    currency: "AUD",
    ledgerBalanceCents: 0,
    recordedBalanceCents: null,
    varianceCents: null,
  },
];

const mockTransactions = [
  {
    transactionId: 10,
    transactionDate: "2026-12-01",
    type: "income",
    amountCents: 5000,
    currency: "AUD",
    description: "Donation",
    category: { name: "Donations" },
  },
  {
    transactionId: 11,
    transactionDate: "2026-12-02",
    type: "expense",
    amountCents: 1299,
    currency: "AUD",
    description: null,
    category: null,
  },
];

vi.mock("../../controllers/financeController.js", () => ({
  getAccountsWithReconciliation: vi.fn(async () => mockAccounts),
  getTransactions: vi.fn(async () => mockTransactions),
  getTransactionCount: vi.fn(async () => 2),
}));

const { financeTools } = await import("../../lib/mcp/tools/finance.mjs");
const { getAccountsWithReconciliation, getTransactions, getTransactionCount } = await import(
  "../../controllers/financeController.js"
);

const accounts = financeTools.find((t) => t.name === "finance_accounts");
const transactions = financeTools.find((t) => t.name === "finance_transactions");

const ctx = {
  user: { userId: 1, username: "treasurer", permissions: ["zander.web.finance"] },
};

describe("finance_accounts", () => {
  it("returns accounts with cents converted to dollars", async () => {
    const result = await accounts.handler({}, ctx);
    expect(result[0].ledgerBalance).toBe(1500.75);
    expect(result[0].recordedBalance).toBe(1500);
    expect(result[0].variance).toBe(0.75);
    expect(result[0].ledgerBalanceCents).toBe(150075);
  });

  it("handles null balances gracefully", async () => {
    const result = await accounts.handler({}, ctx);
    const pettyCash = result.find((a) => a.name === "Petty Cash");
    expect(pettyCash.ledgerBalance).toBe(0);
    expect(pettyCash.recordedBalance).toBeUndefined();
    expect(pettyCash.varianceCents).toBeUndefined();
  });

  it("passes activeOnly to the controller", async () => {
    await accounts.handler({ activeOnly: true }, ctx);
    expect(getAccountsWithReconciliation).toHaveBeenCalledWith({ activeOnly: true });
  });

  it("rejects without finance permission", async () => {
    const noPerms = { ...ctx, user: { ...ctx.user, permissions: [] } };
    await expect(accounts.handler({}, noPerms)).rejects.toThrow("permission");
  });

  it("allows wildcard permission", async () => {
    const wildcard = { ...ctx, user: { ...ctx.user, permissions: ["zander.web.finance.*"] } };
    await expect(accounts.handler({}, wildcard)).resolves.toBeDefined();
  });
});

describe("finance_transactions", () => {
  it("returns transactions with cents converted to dollars", async () => {
    const result = await transactions.handler({}, ctx);
    expect(result.total).toBe(2);
    expect(result.transactions[0].amount).toBe(50);
    expect(result.transactions[1].amount).toBe(12.99);
  });

  it("includes category name and strips null description", async () => {
    const result = await transactions.handler({}, ctx);
    expect(result.transactions[0].category).toBe("Donations");
    expect(result.transactions[0].description).toBe("Donation");
    expect(result.transactions[1].category).toBeUndefined();
    expect(result.transactions[1].description).toBeUndefined();
  });

  it("passes filters and pagination to the controller", async () => {
    await transactions.handler(
      { type: "income", categoryId: 5, dateFrom: "2026-12-01", dateTo: "2026-12-31", limit: 10, offset: 20 },
      ctx
    );
    expect(getTransactions).toHaveBeenCalledWith(
      expect.objectContaining({ type: "income", categoryId: 5, limit: 10, offset: 20 })
    );
    expect(getTransactionCount).toHaveBeenCalledWith(
      expect.objectContaining({ type: "income", categoryId: 5 })
    );
  });

  it("defaults limit to 50 and offset to 0", async () => {
    await transactions.handler({}, ctx);
    expect(getTransactions).toHaveBeenCalledWith(expect.objectContaining({ limit: 50, offset: 0 }));
  });

  it("rejects without finance permission", async () => {
    const noPerms = { ...ctx, user: { ...ctx.user, permissions: [] } };
    await expect(transactions.handler({}, noPerms)).rejects.toThrow("permission");
  });
});
