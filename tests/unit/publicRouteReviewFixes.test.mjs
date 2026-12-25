import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { appealKey, openAppealsByKey } from "../../lib/appealTitle.mjs";
import { clipEmbedText, EMBED_TITLE_MAX, EMBED_DESCRIPTION_MAX } from "../../lib/discord/embedText.mjs";
import { platformRedirectTarget } from "../../routes/redirectRoutes.js";

describe("matching appeal tickets to punishments", () => {
  const ticket = (ticketId, title, status = "open") => ({ ticketId, title, status });

  it("tells ban 1 from mute 1, and 12 from 123", () => {
    const open = openAppealsByKey([
      ticket(50, "Appeal #1 - ban - January 1, 2026 10:00 AM"),
      ticket(51, "Appeal #123 - mute - Unknown date"),
    ]);
    expect(open[appealKey({ type: "ban", punishmentId: 1 })]).toBe(50);
    expect(open[appealKey({ type: "mute", punishmentId: 1 })]).toBeUndefined();
    expect(open[appealKey({ type: "mute", punishmentId: 12 })]).toBeUndefined();
  });

  it("ignores closed appeals and other tickets", () => {
    expect(openAppealsByKey([ticket(1, "Appeal #1 - ban - x", "closed"), ticket(2, "Help with my plot"), ticket(3, null)])).toEqual({});
    expect(openAppealsByKey(null)).toEqual({});
  });
});

describe("clipEmbedText", () => {
  it("leaves short text alone", () => {
    expect(clipEmbedText("hello", EMBED_TITLE_MAX)).toBe("hello");
    expect(clipEmbedText(null, EMBED_TITLE_MAX)).toBe("");
  });

  it("cuts long text to the limit with an ellipsis", () => {
    const title = clipEmbedText(`Ticket #123456: ${"x".repeat(255)}`, EMBED_TITLE_MAX);
    expect(title.length).toBe(EMBED_TITLE_MAX);
    expect(title.endsWith("…")).toBe(true);
    expect(clipEmbedText("y".repeat(5000), EMBED_DESCRIPTION_MAX).length).toBe(EMBED_DESCRIPTION_MAX);
  });
});

describe("platformRedirectTarget", () => {
  it("accepts http(s) URLs", () => {
    expect(platformRedirectTarget("https://discord.gg/abc")).toBe("https://discord.gg/abc");
    expect(platformRedirectTarget("  http://example.com/issues ")).toBe("http://example.com/issues");
  });

  it("rejects blank, missing and non-http values", () => {
    expect(platformRedirectTarget("")).toBeNull();
    expect(platformRedirectTarget(undefined)).toBeNull();
    expect(platformRedirectTarget("javascript:alert(1)")).toBeNull();
    expect(platformRedirectTarget("/local")).toBeNull();
  });
});

describe("wrapped deck view", () => {
  it("escapes '<' in every raw output inside the inline script", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../views/wrapped/show.ejs", import.meta.url)),
      "utf8"
    );
    const raw = src.match(/<%-[\s\S]*?%>/g) || [];
    expect(raw.length).toBeGreaterThan(0);
    for (const tag of raw) {
      if (/include\(/.test(tag)) continue;
      expect(tag).toMatch(/u003c/);
    }
  });
});
