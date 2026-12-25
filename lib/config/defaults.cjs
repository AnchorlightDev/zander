/**
 * lib/config/defaults.cjs
 *
 * What a fresh install boots with. There is no config.json or features.json:
 * settings live in the database and are edited at /dashboard/settings and
 * /dashboard/modules. These defaults are the layer underneath -- what a field
 * shows before anyone has saved it, and what "Reset" returns it to.
 *
 * Deliberately blank rather than example values: a placeholder channel ID or
 * webhook looks configured but silently does nothing.
 *
 * CommonJS so the ~50 modules that load config synchronously with
 * createRequire can keep doing so (see lib/config/store.cjs).
 */

const DEFAULT_CONFIG = {
  debug: false,
  resources: {
    voteWindowDays: 7,
    reviewChannelId: "",
  },
  connection: {
    java: { host: "", port: null },
    bedrock: { host: "", port: 19132 },
  },
  birthday: {
    enabled: false,
    rankGroup: "",
    durationHours: 24,
    serverSlug: "any",
    webhookUrl: "",
  },
  // Printify (physical webstore fulfilment). The API token and shop id are
  // secrets and live in .env (PRINTIFY_API_TOKEN / PRINTIFY_SHOP_ID), not here.
  // autoSendToProduction: when true (default) a paid physical order is sent to
  // production immediately (Printify charges the connected payment method);
  // turn it off to leave orders on hold in Printify for manual review.
  printify: {
    autoSendToProduction: true,
  },
  siteConfiguration: {
    region: {},
    siteUrl: "",
    siteName: "My Community",
    tagline: "",
    keywords: "",
    email: "",
    googleTag: "",
    policy: {
      termsOfService: "",
      rules: "",
      privacy: "",
      refund: "",
    },
    platforms: {
      webstore: "",
      discord: "",
      issueTracker: "",
      knowledgebase: "",
      facebook: "",
      twitter: "",
      instagram: "",
      reddit: "",
      twitch: "",
      youtube: "",
      linkedin: "",
      tiktok: "",
    },
  },
  discord: {
    guildId: "",
    supportPanelChannelId: "",
    supportTicketCategoryId: "",
    botChannelId: "",
    webhooks: {
      welcome: "",
      networkChatLog: "",
      adminLog: "",
      staffChannel: "",
      staffPunishmentNotifications: "",
      webstoreChannel: "",
      forumLog: "",
    },
    nicknameReportChannelId: "",
    roles: {
      verified: "",
      muted: "",
      // Given to members whose Discord is linked to a CFC website account.
      // Bridged forum channels only let this role post and react.
      linked: "",
    },
    punishments: {
      logChannelId: "",
      appealBaseUrl: "/appeal",
      permissions: {
        can_warn: "zander.discord.punish.warn",
        can_kick: "zander.discord.punish.kick",
        can_ban: "zander.discord.punish.ban",
        can_mute: "zander.discord.punish.mute",
        can_view_history: "zander.discord.punish.history",
      },
      requireDmSuccess: false,
    },
    boosterRewards: {
      enabled: false,
      rankGroups: [],
    },
  },
  forums: {
    // Homepage "Latest from the forums" section. Blank slug = every
    // category the visitor can see; count 0 hides the section.
    homepage: {
      categorySlug: "",
      count: 4,
    },
  },
  watch: {
    contentChannelId: "",
    contentPingRoleId: null,
    filters: {
      twitch: { titleMarkers: [], tags: [] },
      youtube: { tags: [], descriptionMarkers: [] },
    },
  },
  events: {
    discordChannelId: "",
    reviewChannelId: "",
  },
  votes: {
    announcementChannelId: "",
  },
  staffAuditReport: {
    enabled: false,
    dayOfWeek: "Monday",
    time: "12:00",
    timezone: "UTC",
    // Delivery: a Discord channel (via the bot) if set, otherwise webhookUrl.
    channelId: "",
    webhookUrl: "",
    // LuckPerms group names whose members are listed in the report.
    staffGroups: [],
  },
  scheduler: {
    // A due run more than this many hours late (e.g. Zander was down) is recorded
    // as "missed" and skipped rather than fired. Runs up to this late run normally.
    missedRunGraceHours: 6,
    // Failed/partial runs post to this Discord webhook (blank = no alert).
    webhookUrl: "",
    // Executor slug a broadcast action targets to run the proxy /alert command.
    // NOTE: the Velocity proxy does not currently poll executor tasks (only
    // backend servers do), so this must point at a target that runs /alert.
    broadcastSlug: "proxy",
  },
  apiRateLimit: {
    // Requests per minute each API client (game servers, the proxy, the
    // uptime monitor) may make across /api/*. A client's own limit on
    // /dashboard/apikeys overrides this; 0 there means unlimited.
    perMinute: 1200,
    // false: an over-limit client is logged (once per minute) but served.
    // true: it gets 429 Too Many Requests until its window resets.
    enforce: false,
  },
  wrapped: {
    minemonitor: {
      baseUrl: "",
      dateFormat: "date",
    },
  },
  compass: {
    // The Compass staff portal signs in via Zander (OIDC). Only users who hold
    // one of these effective LuckPerms group slugs may obtain a token — everyone
    // else is refused at login. This is CONFIGURATION, not code.
    //
    // CFC's real staff ranks (donor/plugin/system groups excluded). This is
    // only the FALLBACK: once Compass's Admin → Access & admins → "Who can sign
    // in" list is saved, Compass pushes it to Zander and that list is used
    // instead (lib/oidc/staffGroups.mjs).
    staffGroups: [
      "staff",
      "administrator",
      "seniorstaff",
      "moderator",
      "developer",
      "juniordeveloper",
      "eventstaff",
      "builder",
      "socialmedia",
      "systemsengineer",
    ],
  },
};

const DEFAULT_FEATURES = {
  announcements: true,
  applications: true,
  forms: true,
  forums: true,
  bedrock: true,
  birthday: true,
  discord: {
    events: {
      generalKenobi: true,
      guildMemberBoost: true,
      guildMemberVerify: true,
      nicknameCheck: true,
      unverifiedReminder: true,
      ipAutoDetect: true,
    },
    punishments: true,
    activityTracking: true,
    // Website forum category <-> Discord forum channel bridge.
    forumBridge: false,
  },
  server: true,
  ranks: true,
  report: true,
  shopdirectory: true,
  vault: true,
  resources: false,
  votes: false,
  contact: false,
  bridge: true,
  filter: {
    link: true,
    phrase: true,
  },
  web: {
    login: true,
    register: true,
    staffTwoStep: true,
  },
  support: true,
  staffAuditReport: true,
  watch: true,
  holograms: true,
  events: true,
  // Claude connector (routes/mcpRoutes.js). Off until an admin opts in.
  mcp: false,
  webstore: true,
  finance: true,
  smDiscord: true,
  smFacebook: true,
  smTwitter: true,
  smInstagram: true,
  smReddit: false,
  smTwitch: true,
  smYouTube: true,
  smLinkedIn: true,
  smTikTok: true,
};

/**
 * Deep-merge `overlay` onto a copy of `base`: plain objects merge key by key,
 * everything else (arrays, scalars, null) replaces. Used to lay an imported
 * legacy config.json over the defaults so keys a newer release added are not
 * lost just because an old file lacked them.
 */
function mergeDeep(base, overlay) {
  const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!isPlain(base) || !isPlain(overlay)) return overlay === undefined ? structuredClone(base) : structuredClone(overlay);
  const out = structuredClone(base);
  for (const [key, value] of Object.entries(overlay)) {
    if (value === undefined) continue;
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    out[key] = isPlain(out[key]) && isPlain(value) ? mergeDeep(out[key], value) : structuredClone(value);
  }
  return out;
}

/**
 * Make `target` hold `source`'s values without replacing any nested object
 * `target` already has -- modules may hold references to e.g. `config.birthday`
 * taken at import time, and those must see the new values. Keys missing from
 * `source` are left alone (source is always defaults-plus-more).
 */
function assignInPlace(target, source) {
  const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  for (const [key, value] of Object.entries(source)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (isPlain(value) && isPlain(target[key])) assignInPlace(target[key], value);
    else target[key] = structuredClone(value);
  }
  return target;
}

module.exports = { DEFAULT_CONFIG, DEFAULT_FEATURES, mergeDeep, assignInPlace };
