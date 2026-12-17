import { describe, it, expect, beforeEach, vi } from "vitest";
import { checkIdempotency, storeIdempotency } from "../../lib/mcp/tools/helpers.mjs";

describe("MCP idempotency cache", () => {
  beforeEach(() => {
    // Clear by storing expired entries; the cache is module-level so we
    // rely on each test using unique keys.
  });

  it("returns null for an empty key", () => {
    expect(checkIdempotency(undefined)).toBeNull();
    expect(checkIdempotency(null)).toBeNull();
    expect(checkIdempotency("")).toBeNull();
  });

  it("returns null for an unknown key", () => {
    expect(checkIdempotency("never-stored")).toBeNull();
  });

  it("returns the stored result within the TTL", () => {
    const result = { message: "created", id: 42 };
    storeIdempotency("key-a", result);
    expect(checkIdempotency("key-a")).toEqual(result);
  });

  it("returns null after the TTL expires", () => {
    const result = { message: "created" };
    storeIdempotency("key-expired", result);
    // Manually age the entry past the 10-minute TTL.
    vi.useFakeTimers();
    vi.advanceTimersByTime(11 * 60 * 1000);
    expect(checkIdempotency("key-expired")).toBeNull();
    vi.useRealTimers();
  });

  it("storeIdempotency is a no-op for empty keys", () => {
    storeIdempotency(undefined, { x: 1 });
    storeIdempotency(null, { x: 1 });
    storeIdempotency("", { x: 1 });
    // No error thrown, and nothing stored.
    expect(checkIdempotency(undefined)).toBeNull();
  });

  it("later store overwrites an earlier one for the same key", () => {
    storeIdempotency("key-overwrite", { v: 1 });
    storeIdempotency("key-overwrite", { v: 2 });
    expect(checkIdempotency("key-overwrite")).toEqual({ v: 2 });
  });
});
