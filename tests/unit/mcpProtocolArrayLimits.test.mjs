import { describe, it, expect } from "vitest";
import { validateArguments } from "../../lib/mcp/protocol.mjs";

const schema = {
  type: "object",
  properties: {
    dates: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: { type: "object", properties: { startAt: { type: "string" } } },
    },
    payload: { type: "object" },
  },
};

describe("validateArguments array limits", () => {
  it("rejects a list longer than maxItems", () => {
    const dates = Array.from({ length: 4 }, () => ({ startAt: "2026-12-01T09:00:00Z" }));
    expect(validateArguments(schema, { dates })).toBe('"dates" must have at most 3 items.');
  });

  it("rejects a list shorter than minItems", () => {
    expect(validateArguments(schema, { dates: [] })).toBe('"dates" must have at least 1 item.');
  });

  it("accepts a list within the limits", () => {
    expect(validateArguments(schema, { dates: [{ startAt: "2026-12-01T09:00:00Z" }] })).toBeNull();
  });

  it("rejects entries that are not objects when the schema says object", () => {
    expect(validateArguments(schema, { dates: [null] })).toBe('"dates[]" must be an object.');
    expect(validateArguments(schema, { dates: ["x"] })).toBe('"dates[]" must be an object.');
    expect(validateArguments(schema, { dates: [[1]] })).toBe('"dates[]" must be an object.');
  });

  it("rejects a non-object for an object argument", () => {
    expect(validateArguments(schema, { payload: "text" })).toBe('"payload" must be an object.');
    expect(validateArguments(schema, { payload: { any: 1 } })).toBeNull();
  });
});
