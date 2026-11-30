import { describe, it, expect, vi } from "vitest";

const rows = [{ logId: 3, creatorId: 5, username: "Mod", logFeature: "FORMS", logType: "SUCCESS", description: "Did a thing", actionedDateTime: "2026-11-30T00:00:00Z" }];
const dbQuery = vi.fn((sql, params, cb) => cb(null, rows));

vi.mock("../../controllers/databaseController.js", () => ({ default: { query: dbQuery } }));

const { auditLogTools, buildLogQuery, likeContains, MAX_LOGS } = await import("../../lib/mcp/tools/auditLogs.mjs");
const search = auditLogTools.find((t) => t.name === "logs_search");
const staff = { user: { userId: 5, permissions: ["zander.web.logs"] } };

describe("buildLogQuery", () => {
  it("with no filters returns the newest 25", () => {
    const { sql, params } = buildLogQuery({});
    expect(sql).not.toMatch(/WHERE/);
    expect(sql).toMatch(/ORDER BY l\.actionedDateTime DESC, l\.logId DESC LIMIT \?$/);
    expect(params).toEqual([25]);
  });

  it("combines every filter with AND, all as parameters", () => {
    const { sql, params } = buildLogQuery({
      user: "Steve", feature: "forms", type: "success", contains: "rank", since: "2026-11-01T00:00:00Z", limit: 500,
    });
    expect(sql).toMatch(/WHERE .* AND .* AND .* AND .* AND /);
    expect(params[0]).toBe("Steve");
    expect(params[1]).toBe(-1); // not a numeric id
    expect(params.slice(2, 5)).toEqual(["forms", "success", "%rank%"]);
    expect(params[5]).toBeInstanceOf(Date);
    expect(params.at(-1)).toBe(MAX_LOGS);
  });

  it("treats a numeric user as an id too", () => {
    expect(buildLogQuery({ user: "42" }).params.slice(0, 2)).toEqual(["42", 42]);
  });

  it("matches LIKE wildcards in the search text literally", () => {
    expect(likeContains("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });

  it("rejects an unreadable date", () => {
    expect(() => buildLogQuery({ since: "last tuesday" })).toThrow(/ISO 8601/);
  });
});

describe("logs_search", () => {
  it("needs zander.web.logs", async () => {
    await expect(search.handler({}, { user: { permissions: [] } })).rejects.toThrow(/zander\.web\.logs/);
    expect(search.permission).toEqual(["zander.web.logs"]);
  });

  it("returns readable entries", async () => {
    expect(await search.handler({ feature: "FORMS" }, staff)).toEqual([
      { logId: 3, when: "2026-11-30T00:00:00Z", by: "Mod", feature: "FORMS", type: "SUCCESS", description: "Did a thing" },
    ]);
  });
});
