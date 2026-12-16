import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Regression: updatePurchasePrintify was called in the Printify webhook handler
 * but not imported, so every shipping update silently crashed and left the
 * purchase unmarked and the customer without a shipping email.
 */

const mockDbQuery = vi.fn();
const mockSendMail = vi.fn().mockResolvedValue(undefined);

vi.mock("../../controllers/databaseController.js", () => ({
  default: { query: mockDbQuery },
  prisma: {},
}));
vi.mock("../../controllers/discordController.js", () => ({
  client: { guilds: { cache: new Map() } },
}));
vi.mock("../../controllers/emailController.js", () => ({
  sendMail: mockSendMail,
}));

const webstoreCtrl = await import("../../controllers/webstoreController.js");

describe("Printify webhook: updatePurchasePrintify import", () => {
  it("updatePurchasePrintify is exported from webstoreController", () => {
    expect(typeof webstoreCtrl.updatePurchasePrintify).toBe("function");
  });

  it("updatePurchasePrintify writes the Printify status to the purchase row", async () => {
    mockDbQuery.mockImplementation((sql, params, cb) => cb(null, { affectedRows: 1 }));

    await webstoreCtrl.updatePurchasePrintify({
      purchaseId: 99,
      printifyStatus: "shipped",
      status: "fulfilled",
    });

    expect(mockDbQuery).toHaveBeenCalledOnce();
    const sql = mockDbQuery.mock.calls[0][0];
    expect(sql).toMatch(/UPDATE webstorePurchases/i);
    expect(sql).toMatch(/printifyStatus/i);
  });
});
