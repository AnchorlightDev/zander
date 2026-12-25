import { describe, expect, it } from "vitest";
import {
  highlightParts, htmlLikePattern, likePattern, parseSearchQuery, postMatches, searchSnippet,
} from "../../lib/forums/forumSearch.mjs";

describe("forum search text", () => {
  it("splits a query into unique words", () => {
    expect(parseSearchQuery("  iron   farm iron ")).toEqual({ query: "iron farm iron", words: ["iron", "farm"], tooShort: false });
  });

  it("ignores missing, repeated and too-short queries", () => {
    expect(parseSearchQuery(undefined).words).toEqual([]);
    expect(parseSearchQuery(["a", "b"]).words).toEqual([]);
    expect(parseSearchQuery("x")).toMatchObject({ words: [], tooShort: true });
  });

  it("searches for wildcards and HTML characters literally", () => {
    expect(likePattern("100%_\\")).toBe("%100\\%\\_\\\\%");
    expect(htmlLikePattern("Q&A")).toBe("%Q&amp;A%");
  });

  it("needs every word, with at least one in the post", () => {
    expect(postMatches(["iron", "farm"], "Iron help", "My farm broke")).toBe(true);
    expect(postMatches(["iron", "farm"], "Iron farm", "Hello")).toBe(false);
    expect(postMatches(["iron", "gold"], "Iron", "iron only")).toBe(false);
    expect(postMatches(["cafe"], "", "The Café")).toBe(true);
  });

  it("cuts the snippet around the match", () => {
    const snippet = searchSnippet(`${"before ".repeat(60)}creeper ${"after ".repeat(60)}`, ["creeper"]);
    expect(snippet).toContain("creeper");
    expect(snippet.startsWith("...")).toBe(true);
    expect(snippet.length).toBeLessThan(220);
  });

  it("marks matches without losing or changing text", () => {
    const parts = highlightParts("Use C++ or <b>c++</b>", ["c++"]);
    expect(parts.map((part) => part.text).join("")).toBe("Use C++ or <b>c++</b>");
    expect(parts.filter((part) => part.match).map((part) => part.text)).toEqual(["C++", "c++"]);
  });
});
