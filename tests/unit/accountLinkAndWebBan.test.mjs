import { describe, it, expect, vi, beforeEach } from "vitest";

const queries = [];
let nextError = null;
vi.mock("../../controllers/databaseController.js", () => {
  const query = (sql, params, cb) => {
    const done = typeof params === "function" ? params : cb;
    queries.push({ sql: String(sql).replace(/\s+/g, " "), params: typeof params === "function" ? [] : params });
    const error = nextError;
    nextError = null;
    done(error, error ? undefined : []);
  };
  return { default: { query }, luckpermsDb: { query }, withPoolTransaction: vi.fn() };
});
vi.mock("../../api/common.js", () => ({ hashEmail: () => "hash" }));

const { UserLinkGetter } = await import("../../controllers/userController.js");
const { hasActiveWebBan, getActiveWebPunishments } = await import("../../controllers/discordPunishmentController.js");

beforeEach(() => {
  queries.length = 0;
  nextError = null;
});

describe("linking a Discord account to a player", () => {
  it("clears an email and password that were set before the player registered", async () => {
    await new UserLinkGetter().link("uuid-1", "123456789");
    const update = queries[0].sql;
    expect(update).toMatch(/password_hash = IF\(account_registered IS NULL, NULL, password_hash\)/);
    expect(update).toMatch(/email = IF\(account_registered IS NULL, NULL, email\)/);
    expect(update).toMatch(/email_verified = IF\(account_registered IS NULL, 0, email_verified\)/);
    // The checks above read account_registered, so it must be assigned after them.
    expect(update.indexOf("account_registered=COALESCE")).toBeGreaterThan(update.indexOf("email_verified_at ="));
  });

  it("keeps the player's code when the link fails", async () => {
    nextError = new Error("deadlock");
    await expect(new UserLinkGetter().link("uuid-1", "123456789")).rejects.toThrow("deadlock");
    expect(queries).toHaveLength(1);
  });
});

describe("website bans", () => {
  it("stop counting once a temporary ban has run out", async () => {
    await hasActiveWebBan(7);
    await getActiveWebPunishments(7);
    for (const { sql } of queries) {
      expect(sql).toMatch(/expires_at IS NULL OR expires_at > UTC_TIMESTAMP\(\)/);
    }
    expect(queries).toHaveLength(2);
  });
});
