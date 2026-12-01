/**
 * lib/announcementBannerStyle.mjs
 *
 * How a website banner (announcementType = 'web') looks. Stored as JSON in
 * announcements.bannerStyle; NULL means the defaults below, so banners saved
 * before this existed keep rendering as a plain blue info banner.
 *
 *   theme        one of THEMES; "custom" uses background/textColour
 *   icon         a Font Awesome solid icon name ("gift", "fa-gift"), or "" for none
 *   title        optional bold heading before the message (80 chars)
 *   buttonText   label of the link button (40 chars, default "Learn more")
 *   background   custom theme only: #rrggbb
 *   textColour   custom theme only: #rrggbb, or "" to pick black/white automatically
 *   dismissible  whether visitors can close it (default true)
 *
 * No DB import, so the dashboard, the post service, the MCP tools and tests
 * all share it.
 */

export const BANNER_THEMES = ["info", "brand", "success", "warning", "danger", "festive", "dark", "custom"];

export const BANNER_THEME_LABELS = {
  info: "Info (blue)",
  brand: "Site colours",
  success: "Success (green)",
  warning: "Warning (amber)",
  danger: "Urgent (red)",
  festive: "Festive (red and green)",
  dark: "Dark",
  custom: "Custom colours",
};

/** Suggested icons for the editor; any Font Awesome solid name is accepted. */
export const BANNER_ICON_SUGGESTIONS = [
  "bullhorn", "circle-info", "triangle-exclamation", "gift", "tree", "snowflake", "calendar-days", "trophy",
  "star", "heart", "cross", "hammer", "screwdriver-wrench", "server", "store", "tag", "users", "comments", "rocket",
];

export const BANNER_LIMITS = { title: 80, buttonText: 40 };

const HEX = /^#[0-9a-f]{6}$/i;
const ICON = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const DEFAULT_BANNER_STYLE = Object.freeze({
  theme: "info",
  icon: "",
  title: "",
  buttonText: "",
  background: "",
  textColour: "",
  dismissible: true,
});

function normaliseIcon(value) {
  const name = String(value ?? "").trim().toLowerCase().replace(/^(fa[srb]?|fa-solid|fa-regular|fa-brands)\s+/, "").replace(/^fa-/, "");
  return ICON.test(name) && name.length <= 40 ? name : "";
}

function normaliseHex(value) {
  const v = String(value ?? "").trim();
  if (/^#[0-9a-f]{3}$/i.test(v)) return ("#" + v.slice(1).split("").map((c) => c + c).join("")).toLowerCase();
  return HEX.test(v) ? v.toLowerCase() : "";
}

/** Parse a stored or submitted value (object or JSON string) into a raw object. */
function toObject(value) {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof value === "object" ? value : {};
}

/** Validation errors for a submitted style; an empty array when it is fine. */
export function validateBannerStyle(value) {
  const errors = [];
  const raw = toObject(value);
  if (raw.theme !== undefined && raw.theme !== "" && !BANNER_THEMES.includes(raw.theme)) {
    errors.push(`WEB: unknown banner theme "${raw.theme}".`);
  }
  if (raw.icon && !normaliseIcon(raw.icon)) errors.push("WEB: the icon must be a Font Awesome icon name, like gift or bullhorn.");
  if (raw.title && String(raw.title).length > BANNER_LIMITS.title) errors.push(`WEB: the banner heading is ${BANNER_LIMITS.title} characters at most.`);
  if (raw.buttonText && String(raw.buttonText).length > BANNER_LIMITS.buttonText) {
    errors.push(`WEB: the button text is ${BANNER_LIMITS.buttonText} characters at most.`);
  }
  if (raw.theme === "custom") {
    if (!normaliseHex(raw.background)) errors.push("WEB: a custom banner needs a background colour like #2f508c.");
    if (raw.textColour && !normaliseHex(raw.textColour)) errors.push("WEB: the text colour must look like #ffffff.");
  }
  return errors;
}

/**
 * The style to store: only known keys, trimmed and clamped. Returns null when
 * everything is the default, so plain banners keep a NULL column.
 */
export function normaliseBannerStyle(value) {
  const raw = toObject(value);
  const theme = BANNER_THEMES.includes(raw.theme) ? raw.theme : "info";
  const style = {
    theme,
    icon: normaliseIcon(raw.icon),
    title: String(raw.title ?? "").trim().slice(0, BANNER_LIMITS.title),
    buttonText: String(raw.buttonText ?? "").trim().slice(0, BANNER_LIMITS.buttonText),
    background: theme === "custom" ? normaliseHex(raw.background) : "",
    textColour: theme === "custom" ? normaliseHex(raw.textColour) : "",
    dismissible: raw.dismissible === undefined ? true : raw.dismissible !== false && raw.dismissible !== "false" && raw.dismissible !== 0,
  };
  if (theme === "custom" && !style.background) style.theme = "info";
  const isDefault = Object.keys(DEFAULT_BANNER_STYLE).every((k) => style[k] === DEFAULT_BANNER_STYLE[k]);
  return isDefault ? null : style;
}

/** Black or white, whichever reads better on the given background. */
export function contrastText(hex) {
  const v = normaliseHex(hex);
  if (!v) return "#111111";
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.4 ? "#111111" : "#ffffff";
}

/**
 * Everything the banner partial needs to render, with defaults filled in. The
 * inline CSS variables are only ever built from validated hex values.
 */
export function resolveBannerStyle(value) {
  const style = { ...DEFAULT_BANNER_STYLE, ...(normaliseBannerStyle(value) || {}) };
  let cssVars = "";
  if (style.theme === "custom" && style.background) {
    const fg = style.textColour || contrastText(style.background);
    cssVars = `--ann-bg:${style.background};--ann-fg:${fg};`;
  }
  return {
    ...style,
    themeClass: `announcementWebBanner--${style.theme}`,
    iconClass: style.icon ? `fa-solid fa-${style.icon}` : "",
    cssVars,
    linkLabel: style.buttonText || "Learn more",
  };
}
