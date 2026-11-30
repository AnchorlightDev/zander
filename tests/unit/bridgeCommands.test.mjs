import { describe, expect, it } from "vitest";
import {
  applyMetadataPlaceholders,
  mergeMetadata,
  normalizeCommand,
  safeJsonParse,
} from "../../lib/bridgeCommands.mjs";

describe("bridgeCommands", () => {
  it("normalizes commands with surrounding whitespace and leading slashes", () => {
    expect(normalizeCommand("  /say hi")).toBe("say hi");
    expect(normalizeCommand("//give x ")).toBe("give x");
    expect(normalizeCommand(42)).toBe("");
  });

  it("fills single- and double-brace placeholders from merged metadata", () => {
    expect(applyMetadataPlaceholders("give {player} diamond {{ amount }}", { player: "Steve" }, { amount: 3 })).toBe(
      "give Steve diamond 3"
    );
    expect(applyMetadataPlaceholders("say {missing}", { player: "Steve" })).toBe("say {missing}");
  });

  it("merges metadata left to right and ignores non-objects", () => {
    expect(mergeMetadata({ a: 1 }, null, [1], { a: 2, b: 3 })).toEqual({ a: 2, b: 3 });
    expect(mergeMetadata(null, "x")).toBeNull();
  });

  it("parses JSON without throwing", () => {
    expect(safeJsonParse('{"player":"Steve"}')).toEqual({ player: "Steve" });
    expect(safeJsonParse("not json")).toBeNull();
    expect(safeJsonParse(null)).toBeNull();
  });
});
