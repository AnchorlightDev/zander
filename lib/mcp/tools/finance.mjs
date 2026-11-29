/**
 * lib/mcp/tools/finance.mjs
 *
 * Read-only finance tools, behind zander.web.finance: account balances and
 * recent transactions. Amounts are returned in whole currency units and in
 * cents, so nothing is lost to rounding.
 */

import {
  getAccountsWithReconciliation,
  getTransactions,
  getTransactionCount,
} from "../../../controllers/financeController.js";
import { compact, requireAny } from "./helpers.mjs";

const NODE = ["zander.web.finance", "zander.web.finance.*"];

function money(cents) {
  if (cents === null || cents === undefined) return undefined;
  return Number((Number(cents) / 100).toFixed(2));
}

export const financeTools = [
  {
    name: "finance_accounts",
    title: "Account balances",
    feature: "finance",
    permission: NODE,
    description: "Every finance account with its ledger balance, latest recorded balance and variance.",
    inputSchema: {
      type: "object",
      properties: { activeOnly: { type: "boolean", description: "Only active accounts (default false)." } },
    },
    annotations: { readOnlyHint: true },
    async handler({ activeOnly }, ctx) {
      requireAny(ctx.user, NODE, "view finance");
      const accounts = await getAccountsWithReconciliation({ activeOnly: Boolean(activeOnly) });
      return accounts.map((a) =>
        compact({
          accountId: a.accountId,
          name: a.name,
          type: a.accountType || undefined,
          currency: a.currency,
          ledgerBalance: money(a.ledgerBalanceCents),
          recordedBalance: money(a.recordedBalanceCents),
          variance: money(a.varianceCents),
          ledgerBalanceCents: a.ledgerBalanceCents,
        })
      );
    },
  },
  {
    name: "finance_transactions",
    title: "List transactions",
    feature: "finance",
    permission: NODE,
    description: "Finance transactions, newest first. Filter by type (income/expense), category id or a date range.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", description: "e.g. income or expense." },
        categoryId: { type: "integer", minimum: 1 },
        dateFrom: { type: "string", description: "ISO date, inclusive." },
        dateTo: { type: "string", description: "ISO date, inclusive." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Default 50." },
        offset: { type: "integer", minimum: 0 },
      },
    },
    annotations: { readOnlyHint: true },
    async handler({ type, categoryId, dateFrom, dateTo, limit, offset }, ctx) {
      requireAny(ctx.user, NODE, "view finance");
      const filters = { type, categoryId, dateFrom, dateTo };
      const [rows, total] = await Promise.all([
        getTransactions({ ...filters, limit: limit || 50, offset: offset || 0 }),
        getTransactionCount(filters),
      ]);
      return {
        total,
        transactions: rows.map((t) =>
          compact({
            transactionId: t.transactionId,
            date: t.transactionDate,
            type: t.type,
            amount: money(t.amountCents),
            currency: t.currency,
            description: t.description || undefined,
            category: t.category?.name || undefined,
          })
        ),
      };
    },
  },
];
