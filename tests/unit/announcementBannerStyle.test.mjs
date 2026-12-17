import { describe, it, expect } from "vitest";
import {
  normaliseBannerStyle,
  validateBannerStyle,
  resolveBannerStyle,
  contrastText,
} from "../../lib/announcementBannerStyle.mjs";

describe("normaliseBannerStyle", () => {
  it("stores nothing for the default look", () => {
    expect(normaliseBannerStyle(null)).toBeNull();
    expect(normaliseBannerStyle({ theme: "info", dismissible: true })).toBeNull();
  });

  it("keeps known keys, clamps lengths and tidies the icon name", () => {
    const s = normaliseBannerStyle({ theme: "warning", icon: "fa-solid fa-Gift", title: "x".repeat(200), extra: 1 });
    expect(s).toMatchObject({ theme: "warning", title: "x".repeat(80) });
    expect(s.icon).toBe("gift");
    expect(normaliseBannerStyle({ icon: "fa-gift" }).icon).toBe("gift");
    expect(s).not.toHaveProperty("extra");
  });

  it("only keeps colours for the custom theme, and falls back without a background", () => {
    expect(normaliseBannerStyle({ theme: "brand", background: "#ffffff" }).background).toBe("");
    expect(normaliseBannerStyle({ theme: "custom", background: "#abc" }).background).toBe("#aabbcc");
    expect(normaliseBannerStyle({ theme: "custom", background: "red" })).toBeNull();
  });

  it("accepts a JSON string from the database", () => {
    expect(normaliseBannerStyle('{"theme":"dark","dismissible":false}')).toMatchObject({ theme: "dark", dismissible: false });
  });
});

describe("validateBannerStyle", () => {
  it("explains what is wrong", () => {
    expect(validateBannerStyle({ theme: "neon" })[0]).toMatch(/unknown banner theme/);
    expect(validateBannerStyle({ icon: "<script>" })[0]).toMatch(/Font Awesome/);
    expect(validateBannerStyle({ theme: "custom" })[0]).toMatch(/background colour/);
    expect(validateBannerStyle({ buttonText: "x".repeat(41) })[0]).toMatch(/40 characters/);
    expect(validateBannerStyle({ theme: "custom", background: "#2f508c", icon: "gift" })).toEqual([]);
  });
});

describe("resolveBannerStyle", () => {
  it("fills in defaults for the partial", () => {
    expect(resolveBannerStyle(null)).toMatchObject({ themeClass: "announcementWebBanner--info", iconClass: "", cssVars: "", linkLabel: "Learn more", dismissible: true });
  });

  it("picks readable text on a custom background unless one is set", () => {
    expect(resolveBannerStyle({ theme: "custom", background: "#ffee88" }).cssVars).toBe("--ann-bg:#ffee88;--ann-fg:#111111;");
    expect(resolveBannerStyle({ theme: "custom", background: "#ffee88", textColour: "#ff0000" }).cssVars).toBe("--ann-bg:#ffee88;--ann-fg:#ff0000;");
    expect(contrastText("#000000")).toBe("#ffffff");
  });
});
