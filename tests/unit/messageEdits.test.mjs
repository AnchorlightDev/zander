import { describe, expect, it } from "vitest";
import { isRealEdit, isUnfurlOrFlagUpdate } from "../../lib/discord/messageEdits.mjs";

const msg = (content, editedTimestamp = null, extra = {}) => ({ content, editedTimestamp, ...extra });

describe("isRealEdit", () => {
  it("ignores a link preview resolving on a never-edited message", () => {
    const link = "check this https://example.com";
    expect(isRealEdit(msg(link), msg(link))).toBe(false);
  });

  it("ignores a masked hyperlink unfurling", () => {
    const link = "[our site](https://example.com)";
    expect(isRealEdit(msg(link), msg(link))).toBe(false);
  });

  it("ignores an unfurl on an earlier-edited message (timestamp unchanged)", () => {
    expect(isRealEdit(msg("https://a.test", 1000), msg("https://a.test", 1000))).toBe(false);
  });

  it("ignores an unfurl even if the cached text somehow differs, when nothing was edited", () => {
    expect(isRealEdit(msg("https://a.test"), msg("https://a.test "))).toBe(false);
  });

  it("logs a real edit", () => {
    expect(isRealEdit(msg("helo https://a.test"), msg("hello https://a.test", 2000))).toBe(true);
  });

  it("ignores a re-save with identical text", () => {
    expect(isRealEdit(msg("same", 1000), msg("same", 2000))).toBe(false);
  });

  it("trusts the edit timestamp when the old message is uncached", () => {
    expect(isRealEdit({ partial: true }, msg("text", 2000))).toBe(true);
    expect(isRealEdit({ partial: true }, msg("https://a.test"))).toBe(false);
    expect(isRealEdit(null, msg("text"))).toBe(false);
  });
});

describe("isUnfurlOrFlagUpdate", () => {
  it("treats a never-edited message's update as an unfurl or flag change", () => {
    expect(isUnfurlOrFlagUpdate({ partial: true }, msg("https://a.test"))).toBe(true);
    expect(isUnfurlOrFlagUpdate(msg("x"), msg("x"))).toBe(true);
  });

  it("treats an unchanged edit timestamp as not an edit", () => {
    expect(isUnfurlOrFlagUpdate(msg("x", 5), msg("x", 5))).toBe(true);
  });

  it("lets a real edit through", () => {
    expect(isUnfurlOrFlagUpdate(msg("x", 5), msg("y", 9))).toBe(false);
    expect(isUnfurlOrFlagUpdate({ partial: true }, msg("y", 9))).toBe(false);
  });
});
