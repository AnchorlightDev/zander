import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Static checks that keep every page usable without a mouse. They read the
// templates directly, so a new page is covered as soon as it is added.

function templates(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "email" ? [] : templates(path);
    return entry.name.endsWith(".ejs") ? [path] : [];
  });
}

// EJS output becomes a placeholder and EJS logic disappears, so that a ">"
// inside <% %> cannot end a tag early.
function toHtml(source) {
  return source
    .replace(/<%#[\s\S]*?%>/g, "")
    .replace(/<%[-=][\s\S]*?%>/g, "VALUE")
    .replace(/<%[\s\S]*?%>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

const pages = templates("views").map((path) => ({
  path: path.replaceAll("\\", "/"),
  html: toHtml(readFileSync(path, "utf8")),
}));

function* controls(html) {
  for (const open of html.matchAll(/<(a|button)\b([^>]*)>/g)) {
    const start = open.index + open[0].length;
    const end = html.indexOf(`</${open[1]}>`, start);
    if (end !== -1) yield { tag: open[1], attrs: open[2], inner: html.slice(start, end) };
  }
}

// Filled in by script before they are shown.
const NAMED_BY_SCRIPT = /data-report-link|announcement-popup-button/;

function hasName({ attrs, inner }) {
  if (/aria-label|title=/.test(attrs) || NAMED_BY_SCRIPT.test(attrs)) return true;
  if (/alt="[^"]+"|aria-label/.test(inner)) return true;
  return inner.replace(/<[^>]*>/g, "").replace(/&nbsp;|&times;|\u00d7/g, "").trim() !== "";
}

function offenders(check) {
  return pages.flatMap(({ path, html }) => check(html).map((found) => `${path}: ${found}`));
}

describe("keyboard access", () => {
  it("finds the templates", () => {
    expect(pages.length).toBeGreaterThan(100);
  });

  it("gives every icon-only link and button a name", () => {
    expect(offenders((html) => [...controls(html)].filter((c) => !hasName(c)).map((c) => `<${c.tag}${c.attrs}>`))).toEqual([]);
  });

  it("does not nest a button in a link, which makes two tab stops for one action", () => {
    expect(
      offenders((html) =>
        [...controls(html)]
          .filter((c) => (c.tag === "a" ? /<button\b/ : /<a\b/).test(c.inner))
          .map((c) => `<${c.tag}${c.attrs}>`)
      )
    ).toEqual([]);
  });

  it("does not hide file inputs with d-none, which removes them from the tab order", () => {
    expect(
      offenders((html) => (html.match(/<input\b[^>]*>/g) || []).filter((tag) => /type="file"/.test(tag) && /\bd-none\b/.test(tag)))
    ).toEqual([]);
  });

  it("does not put inline click handlers on elements that cannot be focused", () => {
    expect(
      offenders((html) =>
        (html.match(/<(?:div|span|li|tr|td|i|img|p|h[1-6])\b[^>]*\bonclick=[^>]*>/g) || []).filter((tag) => !/tabindex=/.test(tag))
      )
    ).toEqual([]);
  });

  it("closes menus on Escape instead of holding them open while focused", () => {
    expect(readFileSync("assets/css/style.css", "utf8")).not.toMatch(/\.dropdown:focus-within/);
  });
});
