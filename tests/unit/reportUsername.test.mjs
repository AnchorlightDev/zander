import { describe, expect, it } from "vitest";
import { checkReportedUsername, isSelfReport } from "../../lib/reportUsername.mjs";

describe("checkReportedUsername", () => {
  it("accepts legal Minecraft names for in-game, web and forum reports", () => {
    for (const platform of ["INGAME", "WEB", "FORUM", "web"]) {
      expect(checkReportedUsername("  Steve_123 ", platform)).toEqual({
        ok: true,
        username: "Steve_123",
        needsLookup: true,
      });
    }
  });

  it("accepts a Bedrock player's name, which is stored with a leading dot", () => {
    expect(checkReportedUsername(".Steve_123", "FORUM")).toEqual({ ok: true, username: ".Steve_123", needsLookup: true });
    expect(checkReportedUsername("..Steve", "FORUM").ok).toBe(false);
    expect(checkReportedUsername("Ste.ve", "FORUM").ok).toBe(false);
  });

  it("rejects names Minecraft would never allow", () => {
    for (const bad of ["ab", "a".repeat(17), "bad name", "evil<b>", "dash-name", "émile", "@everyone"]) {
      const result = checkReportedUsername(bad, "INGAME");
      expect(result.ok, bad).toBe(false);
      expect(result.message).toMatch(/not a valid Minecraft username/);
    }
  });

  it("rejects an empty or missing name", () => {
    expect(checkReportedUsername("   ", "WEB").ok).toBe(false);
    expect(checkReportedUsername(undefined, "WEB").ok).toBe(false);
    expect(checkReportedUsername(42, "WEB").ok).toBe(false);
  });

  it("only bounds the length of Discord names and skips the network lookup", () => {
    expect(checkReportedUsername("some.discord_user", "DISCORD")).toEqual({
      ok: true,
      username: "some.discord_user",
      needsLookup: false,
    });
    expect(checkReportedUsername("x".repeat(33), "DISCORD").ok).toBe(false);
  });
});

describe("isSelfReport", () => {
  it("compares case-insensitively and ignores surrounding spaces", () => {
    expect(isSelfReport("Steve", " steve ")).toBe(true);
    expect(isSelfReport("Steve", "Alex")).toBe(false);
    expect(isSelfReport(null, "Steve")).toBe(false);
  });
});
