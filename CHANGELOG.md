# Changelog

## 2.4.0

### Upgrading from 2.3.0

Read these before deploying.

- **6 database migrations** (`0095`-`0100`) run on deploy via `npm run build`. `0095` adds a per-client rate limit column to API clients. `0098` adds forum time poll tables. `0099` adds availability windows to webstore item settings. `0100` adds rank-restricted webstore products. Take a database backup first.
- **API rate limiting defaults to observe mode.** Per-client limits and failed-auth throttling are active but only logged until `apiRateLimit.enforce` is turned on in site settings.

### New

- **Webstore: rank billing variants.** Each rank can have Monthly, 6 Months, 12 Months and Permanent billing options, selectable from a dropdown on the store card. The permanent (one-time) variant is selected by default.
- **Webstore: variant groups.** Products that share a `variant_group` Stripe metadata key merge into one card with a dropdown selector. Purchase limits can be shared across variants via `purchase_limit_group`.
- **Webstore: category tabs.** When products span multiple categories, pill tabs appear above the store to filter by category.
- **Webstore: countdown timers.** Products with an end date show a live countdown on their card.
- **Webstore: order emails.** Buyers receive an order confirmation email, and for physical items, shipping and delivery notification emails via the Printify webhook.
- **Webstore: address autocomplete.** The shipping form suggests addresses via OpenStreetMap Nominatim as the buyer types.
- **Webstore: rank-restricted products.** A product can require the buyer to hold a specific rank before it appears in the store.
- **Events: iCal export and calendar feed.** Each event has an "Add to Calendar" download, and the events page offers a subscribable `.ics` feed URL.
- **Forums: time polls.** A discussion can include a time poll (availability / scheduling poll) with configurable slot size, daily window and closing date. Poll results show on a timeline grid. Time polls are exposed over MCP.
- **API rate limiting.** Each API client has a per-minute request limit (configurable per client or site-wide), with an observe mode that logs before enforcing. Failed API key attempts are throttled per IP before any database lookup.
- **API key scope editing.** Scopes on an existing API client can be changed from the dashboard instead of creating a new key.
- **Announcements: customisable website banners** with theme, icon, heading, button text and colours.
- **Keyboard navigation.** Tab-focusable controls and keyboard shortcuts across the public site and dashboard.
- **MCP tools:** forms, audit log search, resources, player reports, forum post editing, scheduler enhancements, and forum polls and time polls.

### Changed

- **Webstore product cards reworked for mobile.** Cards use a side-by-side layout on phones; rank cards stack the image above the content.
- **Webstore command enqueue** is wrapped in a transaction so a Stripe retry cannot double-grant or leave commands half-delivered.

### Fixed

- **Webstore: hidden variants no longer appear** in variant group dropdowns.
- **Webstore: variant dropdown** sorts by sort order instead of alphabetically.
- **Webstore: Stripe description** no longer shows "undefined" on payments; the shipping form no longer prefills the Minecraft username as the name.
- **Webstore: Printify webhook** handles validation errors and empty payloads without crashing.
- **MCP announcement create** cascades top-level `startDate`/`endDate` to all platforms.
- **Form CSV export** no longer crashes, and profile pages handle missing avatars.
- **Moved forum discussions** get a free slug in the target category instead of colliding.
- **Cron error handling** improved so one failing job does not block others.
- **Event race conditions** and forum null-author bypass resolved.

## 2.3.0

### Upgrading from 2.2.0

Read these before deploying.

- **18 database migrations** (`0077`–`0094`) run on deploy via `npm run build`. `0081` moves holograms into announcements: it creates a post for every existing announcement, copies each `hologram_messages` frame in as a hologram announcement, then **drops `hologram_messages`**. `0082` moves scheduled Discord embeds into scheduler jobs and drops `scheduledDiscordMessages`. `0092` adds Printify fulfilment columns to the webstore, and `0093`-`0094` add and reconcile a per-category Discord updates channel for forums. Take a database backup first.
- **Rebuild and update every plugin.** `zander-velocity` is needed for per-server tips (an older proxy only receives tips set to all servers, so targeted tips won't show until it is updated). `zander-hub` adds seasonal snow and `/connect`, and fixes permission names. `zander-addon` adds the hologram line-width setting and review fixes. `zander-auth` carries review fixes.
- **New optional environment variables** (see `.env.example`):
  - `emailTransport`, `graphMailTenantId`, `graphMailClientId`, `graphMailClientSecret`, `graphMailSender` to send email through Microsoft Graph. Leave `emailTransport` unset to keep SMTP.
  - `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` for contact form spam protection. Leave blank to disable.
  - `PRINTIFY_API_TOKEN`, `PRINTIFY_SHOP_ID` for Printify physical-product fulfilment. Leave blank to disable.
- **Permission changes:**
  - `zander.web.holograms` is removed; holograms are part of announcements (`zander.web.announcements`). `/dashboard/holograms` redirects there.
  - `zander.web.scheduler` now covers every scheduler action, including commands.
  - New: `zander.web.server.access`, `zander.web.webstore.manage`, `zander.web.reports.manage`.
  - `zander.forums.moderate`, `zander.forums.discussion.lock`, `zander.forums.discussion.sticky` and `zander.forums.discussion.archive` are now enforced in MCP forum tools (they were already needed on the website).
  - Regenerate the docs site's permission tables with `node scripts/permissionsTable.mjs`.
- **New modules start switched off:** Forum ↔ Discord bridge and the Claude connector (MCP). Turn them on at **Dashboard → Modules** if wanted.
- **Servers need a Velocity name** (Dashboard → Servers) for server access and per-server tips to list them.
- **Hub seasonal snow** is on by default (December, Sydney time). Configure it under `seasonal-snow` in the hub's `config.yml`, or set `enabled: false`.
- **The ranks page now lives in the webstore.** `/ranks` keeps working.

### New

- **Announcements scheduler.** One post can publish to several platforms at once (site banner, popup, in-game tip, server-list MOTD, hologram), each with its own schedule, from a step-by-step editor. Holograms are now an announcement platform, with groups, frame ordering and countdowns.
- **Unified scheduler.** Jobs run on a schedule (one-off or recurring) and can run server commands or saved routines, send Discord embeds, publish forum drafts, enable or disable announcement posts, send in-game broadcasts, show or hide webstore products, and open or close server access. Includes run history and placeholders such as `{date}`, `{week}` and `{runNumber}`.
- **In-game tips can target specific servers.** Send a tip to every server, or tick one or more servers (e.g. just Survival) in the In-game tip tab.
- **Forum drafts and scheduled threads.** Save a discussion as a draft, or schedule it to publish at a set time. Discussions show a view count.
- **Wrapped.** A yearly recap deck for players, with separate Minecraft and Discord reputation and an admin-managed soundtrack (upload or URL). Players are now invited through a home-page modal and site banner rather than a login redirect, and availability can be toggled from scheduler actions.
- **Anonymous gifting** in the webstore. The recipient sees "Anonymous" instead of the buyer's name.
- **Webstore categories sync from Stripe**, and products can be shown or hidden on a schedule.
- **Claude connector (MCP).** Staff can connect Claude to Zander, with tools limited by their permissions. Off by default. Tools cover a wide surface, each gated by the same module switch and permission node as the dashboard:
  - Forums: list categories and discussions, read a discussion, start one (as a draft or published), reply, edit posts, lock/pin/archive, move, schedule changes, publish drafts, read polls and time polls, delete (`zander.web.forums`, `zander.forums.moderate`).
  - Events: list, read, create, update, approve, publish (one-step from draft), schedule publication, create a series, bulk-update (`zander.web.events.edit`, `zander.web.events.review`).
  - Announcements: create (multi-platform including Discord), update, delete, with idempotency keys and banner styling (`zander.web.announcements`).
  - Discord: list channels, post a message or embed immediately (`zander.web.announcements` or `zander.web.scheduler`).
  - Members: search and look up members; reveal a login email with `zander.web.users.email` (`zander.web.users`).
  - Ranks and permissions: list ranks, see a member's, assign, remove; find who holds a permission node in LuckPerms (`zander.web.rank`).
  - Servers: list servers and ranks, see who may join, grant/revoke a player, change rank access (`zander.web.server`, `zander.web.server.access`).
  - Finance: account balances and transactions, read-only (`zander.web.finance`).
  - Webstore: list products, get details, create and edit products (Stripe + settings), manage grant/revoke commands, Printify integration, recent purchases, member purchase history (`zander.web.webstore`, `zander.web.webstore.manage`).
  - Scheduler: list jobs and runs, create, update, enable/disable, preview actions, add/remove individual actions (`zander.web.scheduler`).
  - Forms: list forms, read submissions, approve or deny a submission (`zander.web.forms`).
  - Audit log: search and filter the staff audit log (`zander.web.logs`).
  - Resources: list, read, suggest, vote on, approve or reject community resource suggestions (`zander.web.resources`, `zander.web.resources.review`).
  - Reports: list player reports by status, resolve, dismiss or reopen with staff channel notification (`zander.web.reports`, `zander.web.reports.manage`).
  - Command bridge: queue a console command or a saved routine, read the queue (`zander.web.bridge`).
  - Badges: list, see a member's, assign, remove (`zander.web.badges`).
  - Support: list and read tickets, reply, change status (`zander.web.tickets`).
  - Punishments: list web and in-game punishments, issue web punishments (`zander.web.punishment.view`, `zander.web.punishments`).
  - Image uploads: upload a base64 image to Cloudinary for use in events, announcements, etc.
  - Idempotency keys on create tools prevent accidental duplicates.
- **Cloudflare Turnstile** protects the contact form when keys are set.
- **Email through Microsoft Graph.** Send site email from a Microsoft 365 mailbox (including shared mailboxes) using an app registration, without SMTP AUTH.
- **Seasonal hub snow.** The hub world snows through December; snow layers and ice never form, and each chunk returns to its original biome afterwards.
- **Events:** all-day events in the calendar, and event template banners.
- **Forms:** labels can be multi-sentence prompts.
- **Hologram text** is sanitised, and the line width is configurable.
- **Compass sign-in** takes its staff ranks from Compass, and the "Staff only" page explains why a sign-in was refused.
- **Forum ↔ Discord forum channel bridge.** A forum category can be bridged to a Discord forum channel (e.g. Shopping District ↔ #shopping-district). New discussions become Discord forum posts and new Discord posts become discussions; replies (including who they reply to), edits, deletes, locks, renames and reactions sync both ways. Website posts appear in Discord under the player's Minecraft name and head. Deleting a Discord post archives the website discussion instead of deleting it. Only members whose Discord is linked to a website account can post or react in a bridged channel; anything else is removed and the member is DMed how to link. Only content created after a channel is bridged syncs. Turn on **Forum ↔ Discord bridge** under **Dashboard → Modules**, set the new **Linked account role** under **Settings → Discord**, then pick the channel on the category under **Forums → Categories**. Website changes are queued and retried, so a Discord outage loses nothing; posts made in Discord while the bot was offline are picked up when it reconnects.
- **Reactions on forum posts.** Each post has a reaction bar; reactions made in Discord on a bridged post show here too.
- **Linked account Discord role.** `discord.roles.linked` is given to members whose Discord is linked to a website account and removed when they unlink, with a 30-minute reconcile.

- **Server access from the dashboard.** Each server has a new **Velocity name** (its name in Velocity's config) and an **Access** page listing every LuckPerms rank to tick, plus individual players who can be added permanently or until a date and time. Velocity lets players onto a server when they hold `serverpermissions.server.<name>`; the page shows what LuckPerms really holds and queues `lp group|user … permission set/unset/settemp` commands through the addon, so changes apply within about a minute. Ticking **default** opens a server to everyone. Grants limited to a server/world, denials and wildcard ranks are shown and left alone. New permission `zander.web.server.access`. Migration `0090_server_velocity_name`.
- **Scheduler: Server access action.** Let ranks join a server, or remove them, at a set time — e.g. open the dev server to supporters when a dev test starts and close it when it ends.

- **See scheduled forum threads.** Scheduled threads now show in an info box at the top of their board: moderators see every one queued there (with author and publish time), members see their own. Moderators also get an **All Scheduled Threads** list on **My Drafts**. Drafts stay private to their author.

- **Application forms can require a minimum account age.** A new "Account age (days)" eligibility rule gates applications on how long ago the member joined the community, independent of how active they have been. Set it per form or as a site-wide default at **Dashboard → Forms**, the same place as the playtime, clean-record and activity rules.

- **Forums: per-category Discord updates.** New topics and replies post to a chosen Discord channel (searchable picker) instead of a webhook. Bridged channels can be opened to everyone, with the bot policing posts from members who have not linked their account.
- **Webstore: Printify fulfilment** for physical products, plus a per-item non-giftable flag and a per-account purchase limit.
- **Tickets:** staff can now see a member's tickets, with supporting UI.
- **Forums** are excluded from the sitemap, with `noindex` meta on forum pages.

### Changed

- **The ranks page is part of the webstore**, with category support in the perk overlay.
- **Every dashboard page works on phones.** Tables stack into cards on small screens, and the events calendar opens on the month list.
- **The Discord bot retries its login** with backoff when Discord's gateway is briefly unavailable at startup, instead of staying offline until the next restart.
- **Full-repo review fixes** across the dashboard, auth and OIDC, the database layer, the API, the Discord bot, the Java plugins, the public site, webstore and finance, forums, and scheduled jobs.
- **Scheduler → Forum tab links work.** Thread titles now open the thread instead of a dead `/forum/thread/` link.
- **`/forcelink` and `/lp-audit` permissions** (`zander.discord.forcelink`, `zander.discord.lpaudit`) can now be ticked in the ranks dashboard.
- **The unused `internal` API scope has been removed** from the API Keys page. No route ever required it; existing keys that have it are unaffected.
- **Removed unused variables from `.env.example`:** `STRIPE_PRICE_MAP_TOKEN_*`, `STRIPE_PRICE_SUPPORTER_MONTHLY` and `MINEMONITOR_DATE_FORMAT`.

### Documentation

- **All documentation now lives at [anchorlight.dev/docs/products/zander](https://anchorlight.dev/docs/products/zander).** The guides that were in `docs/`, `SETUP.md` and the plugin READMEs have moved there and been brought up to date for 2.2.0. The README, `SETUP.md` and the plugin READMEs now point to the site.
- **Dashboard "Documentation" links** go to the matching pages on the docs site. Several pointed at old page names that no longer existed.
- **The permission reference is generated from the registry.** `node scripts/permissionsTable.mjs` prints the tables for the docs site's permissions page, so the published list matches the ranks dashboard checklist.

### Fixed

- **Shop directory stock.** Shops QuickShop hasn't counted show "Stock unknown" (website) and "Stock: Unknown" (Discord) instead of looking in stock.
- **Shop directory amounts.** When an owner changes a shop's bundle size (e.g. 1 to 16), the directory now picks up the new amount.
- **Gifts to players who have never joined are refused** before checkout, so nobody is charged for a gift that can't be delivered.
- **Forum links and pasted images.** Bare URLs in posts become links (existing posts too), and pasted, dropped or picked images are uploaded instead of disappearing on save.
- **Staff "Send Password Reset" and "Resend Verification"** always failed; they work again.
- **User detail shows the masked email**, and a staff profile no longer errors when the player has filed no reports.
- **`/connect <server>` works in the hub.** It was declared but had no command behind it. It now asks the proxy to move you, with the same checks as the navigation compass (`serverpermissions.server.<id>`, unknown servers, rate limit).
- **zander-hub permission names match the code.** `plugin.yml` declared `zander.fly` and `zanderhub.build`, but the plugin checks `zander.hub.fly` and `zander.hub.build`; the declarations now use the real names. `zanderhub.portal.admin` now grants every `/zportal` permission and `zanderhub.administrator` grants every hub permission (both previously did nothing).
- **The Finance module switch works.** Switching it off now hides the public Finance Centre and reports, the finance dashboard and `/api/finance`, and drops `/finance` from the sitemap. It was previously only cosmetic.
- **The Punishment commands switch works.** Switching it off now disables `/punish` and the public `/punishments` page; before, it only hid a menu link.
- **"Require punishment DM to succeed" works.** When it is on and the user can't be sent a DM (for example, they have DMs closed), the punishment is not applied and staff are told why. The setting previously did nothing.
- **Live-stream announcements use your site's address** instead of a hard-coded `craftingforchrist.net/watch`.
- **`.env.example` no longer sets `TRUST_PROXY_HOPS=1`.** On Render that value stops the session cookie being set and breaks every login; leave the variable unset. `SETUP.md` and the 2.2.0 upgrade notes said to set it and have been corrected.
- **Wrapped** summary image saves via Web Share on mobile and Safari.
- **Announcements:** corrected the redirect syntax for holograms paths.
- **Discord:** the verification welcome message is guarded against bulk role syncs.
- **Tickets:** in-progress tickets can now be closed and replied to from the website; the ticket page previously only handled open, pending and closed status.
- **Forms:** a submission now posts to a Discord forum channel that has Require Tag on, instead of being silently dropped when no tag was applied.

## 2.2.0

### Upgrading from 2.1.0

Read these before deploying.

- **`sessionCookieSecret` must be a real secret.** The app now refuses to start if it is shorter than 32 characters or still the example value. Generate one with `openssl rand -hex 32`.
- **Leave `TRUST_PROXY_HOPS` unset** on an https deployment such as Render. The app then trusts the platform proxy, so the Secure session cookie is issued and rate limiting sees each visitor's real IP. **Do not copy `TRUST_PROXY_HOPS=1` from an older `.env.example`:** a numeric hop count can make the app see requests as plain http, which stops the session cookie being set and breaks every login. Only set an exact number if your proxy chain is fixed and the boot log shows `protocol=https`.
- **New environment variables for Compass SSO** (only needed if you run Compass): `OIDC_ISSUER`, `OIDC_JWKS` (generate with `node scripts/generate-oidc-jwks.mjs`), `OIDC_COMPASS_CLIENT_ID`, `OIDC_COMPASS_CLIENT_SECRET`, `OIDC_COMPASS_REDIRECT_URIS` and `OIDC_COMPASS_POST_LOGOUT_URIS`. See `.env.example`.
- **Two new API key scopes.** Give each game server's key the `hologram` scope (or set a dedicated `holograms.api-key` in the addon's `config.yml`) before installing the new `zander-addon`, and keep `bridge` on keys used by the addon's bridge features. The `compass` scope is for the Compass bot only. Keys can't be edited, so to add a scope create a new key at **Dashboard → API Keys**, put it in the server's config, then revoke the old one.
- **New permission nodes:** `zander.web.pages`, `zander.web.menus`, `zander.web.resources`, `zander.web.resources.review`, `zander.web.holograms` and `zander.web.tickets.manage`. Ticket category management now needs `zander.web.tickets.manage`; holders of the old view node lose rename/delete until it is granted.
- **Email error alerts are gone.** `adminErrorEmail` and its ignore list no longer do anything and can be removed from your environment; use Sentry for error reporting.
- **The Discord staff audit log webhook setting has been removed.**
- **The legacy `migration/*.sql` files and `dbinit.sql` are gone.** Prisma migrations are now the only way to create or upgrade the database.
- **10 database migrations** (`0067`–`0076`) run on deploy via `npm run build`. They add tables and columns, and make support tickets' `userId` nullable for guest tickets; nothing is dropped.
- **Node.js 22** is pinned in `.node-version`; the app no longer starts with experimental Node flags (`Procfile` is now `node app.js`).
- **New modules start switched off:** Resources and the Contact form are off by default; turn them on at **Dashboard → Modules**. Holograms are on by default.
- **Plugins:** update `zander-addon` on every game server for holograms.

### New

- **Custom pages** — create, edit and publish your own site pages from the dashboard (`zander.web.pages`).
- **Menu editor** — edit the top bar, header and footer navigation menus (`zander.web.menus`).
- **Resources** — a public resources page with category tabs where members can suggest resources. Staff with `zander.web.resources.review` vote on suggestions within a configurable window, and `zander.web.resources` can decide overdue ones or override the result.
- **Contact form and guest tickets** — people without an account can open a support ticket from the contact form and follow the conversation through a private emailed link.
- **Support dashboard overview** — ticket queue and statistics at a glance for staff.
- **Holograms** — design text holograms in the dashboard (`zander.web.holograms`), grouped and with optional countdowns and expiry times, then place them in-game with `/hologram create <name> <group>`. Servers poll for changes, so edits appear without a restart.
- **Live stream announcements in-game** — when a creator goes live, an in-game tip announces it, and it is removed as soon as the stream ends.
- **Compass SSO** — Zander is now an OpenID Connect provider, so the Compass staff portal signs staff in with their CFC account. Only members of the configured staff ranks can sign in. Compass also gets read-only lookups for groups (with display names), members (with avatars) and Discord identities.
- **Report Message** — right-click a Discord message → Apps → Report Message to report it to staff.
- **Edit scheduled Discord embeds** after creating them; rich-text descriptions are converted to Discord formatting.

### Improved

- **Shop directory** now finds and labels enchanted books, enchanted gear, potions, firework rockets and shulker box contents for shops created since the QuickShop-Hikari item format change. Search for an enchantment such as `sharpness` or `fire protection` and the result shows e.g. "Enchanted Book (Sharpness V)".
- **Account pages** — redesigned registration, email verification, password reset and Minecraft linking pages, with clearer code entry and password rules.
- **Punishment settings** apply as soon as they are saved, without a restart.
- **Discord crons** share one throttled member fetch, so booster rewards, rank role sync, unverified-member reminders and the LuckPerms audit no longer hit Discord's rate limits by running at the same time.

### Security
- Public registration can no longer overwrite the credentials of an existing account that is Discord-linked, verified or registered; it only claims bare profile rows or an unfinished local registration.
- Staff recovery actions (change email, trigger password reset) refuse accounts that hold permissions the actor lacks, a staff-set email is unverified until confirmed, and resets require a verified address.
- Discord login carries an OAuth `state` parameter; the `discordId` cookie used during account linking is signed and the link code endpoint is throttled and reads the id from that cookie, not the form.
- Dashboard proxies (badges, bridge) only forward integer ids, closing a path traversal that reached other internal API endpoints with the internal key.
- Ticket category management moved behind the new `zander.web.tickets.manage` node; the view node no longer lets anyone rename or cascade-delete categories.
- Cookie-authenticated writes are rejected when the browser reports a cross-site origin (Sec-Fetch-Site / Origin), on both site routes and session-authenticated API routes.
- Rate limiting and audit IPs use `req.ip` from Fastify's proxy handling (trusting the platform proxy on https, or an explicit `TRUST_PROXY_HOPS`) instead of the client-controlled first X-Forwarded-For entry; emailed codes are invalidated after five wrong guesses; forgot-password, Minecraft code entry and ticket creation are throttled.
- Password resets invalidate the account's other sessions. The app refuses to start with the example session secret.
- Uploads: 8 MB limit actually enforced (was 1 MiB with a 500), folder restricted by permission, magic-byte and Cloudinary format checks, rate limited; duplicate dashboard handler removed.
- Web push subscriptions must point at a known push service (blind SSRF). Profile social fields are validated (Reddit must be an https reddit.com URL). Vault descriptions are sanitised; announcement, application, vault and event links must be http(s)/mailto/site paths.
- Rich-text sanitiser no longer allows arbitrary `class` values, protocol-relative URLs or unbounded nesting. `/api` 5xx responses no longer echo internal error text. Sentry no longer receives request bodies or cookies.
- LuckPerms rank slugs are validated before use in LIKE patterns; QuickShop and user searches escape LIKE wildcards. `multipleStatements` is off on the main pool.
- Privileged slash commands are guild-only. Rank-permission holders cannot grant nodes to a rank they hold. Placeholder user rows no longer shadow real players in username lookups, nickname enforcement or the birthday rank grant (which now addresses players by UUID).
- Dependencies: all 8 `npm audit` advisories cleared (2 high), including XSS bypasses in `sanitize-html` and denial-of-service issues in `undici` and `nodemailer`. The lockfile was checked against known 2026 npm supply-chain compromises.

### Fixed
- Rank/Discord role sync no longer strips a rank's role from every member when that one rank's lookup fails, and runs are serialised.
- Expired Discord bans/mutes stay active and retry when the Discord call fails instead of being marked expired; `/punish unban` keeps the record if Discord refused.
- Finance month ranges include the last day of the month; a paid webstore order whose item cannot be resolved is marked `failed`, not `fulfilled`; Stripe catalogue fetches are cached for a minute with a timeout.
- Audit timestamp updates no longer throw `ReferenceError` on DB errors; Prisma write-timeout timers are cleared; webhook clients in message listeners are destroyed; Twitch/YouTube crons do not mark every stream offline during an API outage.
- Unverified users can request a new email verification code (resend button, and a fresh code on login) instead of having to re-register.
- Indexes added for sessions, notifications, game sessions, scheduled messages and code tables; the support-message charset conversion is a real migration instead of a boot-time `ALTER`.
- Maintenance scripts under `scripts/` default to dry-run and require `--apply`. Removed the `crypto`, `path` and `querystring` npm packages that shadow Node built-ins; `package-lock.json` is no longer gitignored.
- The addon's command bridge no longer gets 404s from the website: the missing API route was added.
- The verify button on code-entry pages (email verification, password reset) could stay unresponsive because the script looked it up before it existed.
- `zander.web.holograms` was checked by the hologram dashboard but missing from the permission registry, so it couldn't be granted from the ranks permission checklist. It now appears there.

### Documentation

- **New README** — a project overview with a feature tour, architecture diagram, quick start and documentation index.
- **Reference docs moved to `docs/`** — the permission reference, API keys, webstore, creator content, forms and booster rewards guides now live in [`docs/`](docs/). The permission reference is [`docs/permissions.md`](docs/permissions.md).

### Removed

- **Email error alerts** (`adminErrorEmail`) — Sentry covers error reporting.
- **Discord staff audit log webhook** setting.
- **Legacy SQL migration files** (`migration/`) and `dbinit.sql`, replaced by Prisma migrations.
- **Experimental Node flags** from `Procfile` and the npm scripts.

## 2.1.0

### Upgrading from 2.0.0

Read these before deploying.

- **The shared `apiKey` is gone.** Every caller of the API — each Minecraft server, the uptime monitor, and this app itself — now needs its own client key. Create them at **Dashboard → API Keys** (`zander.web.apikeys`); keys look like `zdr_<prefix>_<secret>`. A request carrying the old shared key is rejected with 401.
- **New environment variables:**
  - `INTERNAL_API_KEY` (**required**) — this app's own client key, used for its calls to its own API. Create a client for it at Dashboard → API Keys.
  - `MINEMONITOR_BASE_URL`, `MINEMONITOR_CONNECTION_TOKEN` — see the content filtering note below, and `.env.example`.
- **Content filtering has moved to MineMonitor.** The local `filter.json` word and link lists are gone; the link and phrase filters now ask MineMonitor, which filters through Purify. **If MineMonitor is not configured, or does not answer, content is let through unfiltered.** Set the two `MINEMONITOR_*` variables (or the base URL at Dashboard → Settings → Automation) before deploying if you rely on the filter.
- **Site settings and module switches now live in the database.** `config.json` and `features.json` are no longer read at runtime. On the first boot that finds them, they are imported once into the database. After that, edit settings at **Dashboard → Settings** and switch modules on and off at **Dashboard → Modules**. You can then delete the files.
- **25 database migrations** (`0041`–`0066`) run on deploy via `npm run build`. Migration `0066` cancels leftover duplicate event announcements (see Fixed); nothing is deleted.
- **Node.js 20 or newer** is required.
- **Plugins:** built for Java 21. The Waterfall proxy plugin has been removed; use Velocity.

### New

- **Forms** — build application and survey forms with section breaks, field requirements, eligibility rules, drafts, reapply cooldowns, access codes and optional review. Submissions can open a support ticket or post to a Discord forum thread or DM, and can be exported to CSV. Forms can be duplicated.
- **Webstore** — product and category management, with per-item visibility and settings.
- **Site settings and Modules dashboards** — edit site configuration and turn features on or off without touching files.
- **API Keys dashboard** — issue, scope and revoke a separate key for each API client.
- **Default event announcements** — set Discord, MOTD, in-game tip and website announcements once (Events → Templates → Default Announcements). New events and templates start with them, and **Apply to Existing Events** adds them to upcoming events that don't have them yet.
- **Rank-locked events** — limit an event to certain ranks, with a teaser description shown to everyone else.
- **Discord booster rewards** — give ranks to members who boost the Discord server, and remove them when the boost ends.
- **Rank permissions management** in the dashboard, plus self-promotion rules for rank assignment.
- **Bedrock Edition** landing page and connection details.
- **User profiles** — timezone and birthday.
- **Region settings** — the site's region, country and language, used across the site.
- **Dismissible site-wide banner**; announcements now record when they were created.
- **Verification reminders** for unverified Discord members.
- **Content filtering through MineMonitor** (backed by Purify), including Discord invite-link handling.
- **Latest forum posts on the homepage** — the newest discussions visitors can see, with an excerpt. Show one category (for example network announcements) or all of them, and set how many, at Dashboard → Settings → Watch, Events & Forums.
- **Version and commit** shown in the site and dashboard footers.

### Improved

- **Event announcements move with the event.** Changing an event's date or time reschedules its announcements, on drafts too, and the event page shows when each one will go out.
- **Event templates** pre-fill the new-event form, and the editors give clearer errors.
- **Discord timestamps** in event descriptions render on the site the same way they do in Discord.
- **Locked forum categories** explain what's needed to get access.
- **Event banners** keep their natural aspect ratio on every screen size.
- **Discord role sync** reports what it did and why it failed, and matches users by LuckPerms UUID first, so placeholder accounts no longer get the wrong roles.
- **Discord account linking** resolves conflicts and merges accounts instead of blocking.
- **Sessions** are cached in memory, so most requests no longer read the session from the database.
- **Finance budgets** — entries can be removed from a given month onwards.

### Fixed

- **Event announcements:**
  - Draft events could post their announcements to Discord.
  - Cancelled and deleted events kept announcing: queued Discord messages still went out and MOTDs and banners stayed up.
  - Saving a published event duplicated its announcements.
  - Announcement tokens such as `{discord_f}` and `{endAt}` were posted as raw text.
  - A 0-minute "before event" announcement never sent.
  - Announcements due while the bot was offline were marked failed instead of being retried.
  - Duplicating an event lost its announcements.
  - Editors without reviewer rights could change the announcements of approved and published events.
- **Long report reasons** are trimmed to fit instead of failing to save.
- **Auth utility pages** (password reset and similar) are kept out of search engines.

### Security

- **Content Security Policy**, in report-only mode, with a reporting endpoint.
- **Event descriptions** are sanitised against XSS.
- **Verification and reset codes** are generated with a cryptographic random source.
- **Webhook events** are claimed atomically, so a replayed Stripe event can't be processed twice.
- **Webstore commands** are escaped before being sent to a server.
- **Dependencies** — all known high-severity advisories resolved (`npm audit` is clean).

### Removed

- **Unused files:** about 15 MB of assets (an old admin theme and its fonts and scripts), dead views, and five unused npm packages.
- **`nodemon`** — `npm run dev` now uses Node's built-in `--watch`.
- **The Waterfall plugin.**
