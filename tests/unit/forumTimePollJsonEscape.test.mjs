import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import ejs from "ejs";

// The time poll's data is written into a <script type="application/json">
// block. Any "<" in it must be escaped, or a value holding "</script>" would
// end the block and the rest would be parsed as page HTML.

const source = readFileSync(new URL("../../views/modules/forums/discussion.ejs", import.meta.url), "utf8");
const line = source.split("\n").find((l) => l.includes("data-tpoll-json>"));

const timePoll = {
  slots: [], slotMinutes: 30, allowMaybe: true, showRespondents: true, isOpen: true, viewerCanRespond: true,
  viewer: null, best: [], totalRespondents: 1, organizerTimeZone: "UTC",
  respondentsBySlot: { 1: [{ username: "</script><img src=x onerror=alert(1)>", avatarUrl: null, status: 2 }] },
};

describe("time poll JSON block", () => {
  it("is found in the template", () => {
    expect(line).toBeTruthy();
  });

  it("cannot be closed early by a value", () => {
    const html = ejs.render(line, { timePoll, currentUser: { userId: 1 } });
    const body = html.slice(html.indexOf(">") + 1, html.lastIndexOf("</script>"));
    expect(body).not.toContain("<");
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(JSON.parse(body).respondentsBySlot[1][0].username).toBe("</script><img src=x onerror=alert(1)>");
  });
});
