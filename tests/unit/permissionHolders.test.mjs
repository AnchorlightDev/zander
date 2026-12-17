import { describe, it, expect, vi } from "vitest";
import { parseQuery, classify, findGrantingGroups, grantingGroupNames, candidatePatterns } from "../../lib/permissions/holderSearch.mjs";

describe("parseQuery / classify", () => {
  it("reads a node or a .* prefix and refuses the rest", () => {
    expect(parseQuery("EdenEffects.Pet.Fox")).toEqual({ mode: "node", node: "edeneffects.pet.fox" });
    expect(parseQuery("edeneffects.*")).toEqual({ mode: "prefix", prefix: "edeneffects." });
    expect(() => parseQuery("*")).toThrow();
    expect(() => parseQuery("eden*effects")).toThrow(/trailing/);
    expect(() => parseQuery("drop table;")).toThrow(/not a permission node/);
  });

  it("matches a node and the wildcards that grant it", () => {
    const q = parseQuery("edeneffects.pet.fox");
    expect(classify("edeneffects.pet.fox", q)).toBe("match");
    expect(classify("edeneffects.pet.*", q)).toBe("wildcard");
    expect(classify("edeneffects.*", q)).toBe("wildcard");
    expect(classify("*", q)).toBe("wildcard");
    expect(classify("edeneffects.pet.foxes", q)).toBeNull();
    expect(classify("group.edeneffects", q)).toBeNull();
  });

  it("matches everything under a prefix", () => {
    const q = parseQuery("edeneffects.*");
    expect(classify("edeneffects.admin", q)).toBe("match");
    expect(classify("edeneffects.pet.*", q)).toBe("wildcard");
    expect(classify("edeneffects.*", q)).toBe("wildcard");
    expect(classify("*", q)).toBe("wildcard");
    expect(classify("edeneffectsplus.x", q)).toBeNull();
  });

  it("escapes LIKE characters in the SQL pattern", () => {
    expect(candidatePatterns(parseQuery("edeneffects.pet.snow_golem")).prefixLike).toBe("edeneffects.pet.snow\\_golem%");
  });
});

describe("findGrantingGroups", () => {
  const rows = [
    { name: "gold", permission: "edeneffects.pet.snow_golem", value: 1 },
    { name: "diamond", permission: "group.gold", value: 1 },
    { name: "netherite", permission: "group.diamond", value: 1 },
    { name: "banned", permission: "edeneffects.pet.snow_golem", value: 0 },
    { name: "child-of-banned", permission: "group.banned", value: 1 },
    { name: "owner", permission: "*", value: 1 },
  ];

  it("follows inheritance and counts wildcards, but not negated grants", () => {
    const groups = findGrantingGroups(parseQuery("edeneffects.pet.snow_golem"), rows);
    expect(groups.get("diamond").via).toBe("gold");
    expect(groups.get("netherite").via).toBe("diamond");
    expect(groups.get("owner").nodes[0].kind).toBe("wildcard");
    expect(groups.get("banned").nodes[0].value).toBe(false);
    expect(groups.has("child-of-banned")).toBe(false);
    expect(grantingGroupNames(groups).sort()).toEqual(["diamond", "gold", "netherite", "owner"]);
  });
});

describe("permissions_find_holders tool", () => {
  it("lists groups and players, including group members", async () => {
    vi.resetModules();
    const calls = [];
    vi.doMock("../../controllers/databaseController.js", () => ({
      luckpermsDb: {
        query(sql, params, cb) {
          calls.push(params);
          if (sql.includes("luckperms_group_permissions")) {
            return cb(null, [
              { name: "gold", permission: "edeneffects.pet.fox", value: 1, server: "global", world: "global", expiry: 0 },
              { name: "diamond", permission: "group.gold", value: 1 },
            ]);
          }
          if (sql.includes("up.value = 1")) {
            return cb(null, [{ uuid: "u1", username: "Steve", permission: "group.diamond", server: "global", world: "global" }]);
          }
          return cb(null, [
            { uuid: "u2", username: "Alex", permission: "edeneffects.pet.fox", value: 1, server: "events", world: "global", expiry: 0 },
            { uuid: "u3", username: "Herobrine", permission: "edeneffects.pet.fox", value: 0, server: "global", world: "global", expiry: 0 },
          ]);
        },
      },
    }));
    const { rankTools } = await import("../../lib/mcp/tools/ranks.mjs");
    const tool = rankTools.find((t) => t.name === "permissions_find_holders");
    expect(tool.annotations.readOnlyHint).toBe(true);

    const out = await tool.handler({ permission: "edeneffects.pet.fox" }, { user: { permissions: ["zander.web.ranks"] } });
    expect(out.summary).toBe("2 group(s) and 2 player(s) hold it; 1 player(s) have it denied.");
    expect(out.groups.find((g) => g.group === "diamond").inheritsFrom).toBe("gold");
    expect(out.users.map((u) => u.username)).toEqual(["Alex", "Herobrine", "Steve"]);
    expect(out.users[0].nodes[0]).toMatchObject({ context: "server=events" });
    expect(out.users[1].nodes[0].denied).toBe(true);
    expect(out.users[2].viaGroups).toEqual([{ group: "diamond" }]);
    // The membership query asked for both granting groups.
    expect(calls[2]).toEqual(["group.gold", "group.diamond"]);
    vi.doUnmock("../../controllers/databaseController.js");
  });
});
