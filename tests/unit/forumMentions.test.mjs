import { describe, expect, it } from "vitest";
import { extractMentions, linkMentions } from "../../lib/forums/forumMentions.mjs";

describe("forum mentions", () => {
  it("finds names in text, once each", () => {
    expect(extractMentions("<p>Hi @Steve, (@Alex_1) and @steve. Also&nbsp;@.Bed</p>")).toEqual(["steve", "alex_1", ".bed"]);
  });

  it("ignores emails, links, code and names that are too long", () => {
    const html = `<p>me@steve.com https://x.test/@Steve <a href="#">@Steve</a> <code>@Steve</code> @${"a".repeat(17)}</p><pre>@Steve</pre>`;
    expect(extractMentions(html)).toEqual([]);
    expect(extractMentions(null)).toEqual([]);
  });

  it("links only names that belong to an account, as they are registered", () => {
    expect(linkMentions("<p>@steve @nobody</p>", new Map([["steve", { username: "Steve", uuid: "abc-1" }]]))).toBe(
      '<p><a href="/profile/Steve" class="forums-mention">' +
        '<img src="https://crafthead.net/helm/abc-1/48" alt="" width="18" height="18" loading="lazy">@Steve</a> @nobody</p>'
    );
  });
});
