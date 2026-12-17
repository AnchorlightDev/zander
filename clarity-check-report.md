# Clarity Check Report

Checked: Zander repo (staging branch, v2.4.0) cross-referenced against the
ALD docs site (ald-website repo, docs/products/zander/).

## Part 1: Documentation (ald-website repo)

### Accuracy fixes

Every doc page was compared against the live codebase (v2.4.0). Two full
releases (2.3.0, 2.4.0) were undocumented; version references across all pages
said 2.2.0.

**Version drift (all pages)**
- Updated all version references from 2.2.0 to 2.4.0 across the entire docs site.
- Updated "New in" sections on the product index page to cover 2.3.0 and 2.4.0.

**Pages fully rewritten (content was substantially wrong or incomplete)**

| File | What changed |
|------|-------------|
| `features/announcements.md` | Added hologram and discord as platforms (6 total). Added per-server tip targeting, banner themes, holograms tab reference. |
| `features/holograms.md` | Added prominent "Merged into Announcements" info box. Changed permission from `zander.web.holograms` to `zander.web.announcements`. |
| `features/scheduler.md` | Was "scheduled Discord embeds" only. Now documents the unified scheduler with all 13 action types, run history, placeholders, recurring jobs, missed-run grace period, failure webhooks. |
| `features/webstore.md` | Added variant groups, category tabs, countdown timers, order emails, address autocomplete, rank-restricted products, Printify integration, non-giftable flag, per-account purchase limit, anonymous gifting, Stripe metadata, transactional command enqueuing. |
| `upgrading.md` | Was "Upgrading to 2.2.0" only. Now covers three upgrade paths: 2.3.0 to 2.4.0, 2.2.0 to 2.3.0, and 2.1.0 to 2.2.0. |

**Pages with targeted corrections**

| File | What changed |
|------|-------------|
| `index.md` | Version 2.2.0 to 2.4.0, updated "New in" sections, fixed upgrading link, updated plugin descriptions. |
| `features/index.md` | Updated feature table, removed Holograms as separate row, added AI and Integrations section (MCP, Wrapped). |
| `permissions.md` | Removed `zander.web.holograms`. Added `zander.web.mcp`, `zander.web.wrapped`, `zander.web.server.access`, `zander.web.reports.manage`, `zander.forums.schedule`. |
| `api/authentication.md` | Fixed "keys can't be edited" to say scopes CAN be edited. Added rate limiting section. Removed `internal` scope. |
| `configuration.md` | Added new env vars (emailTransport, PRINTIFY, TURNSTILE, GRAPH). Updated modules list. Added Threads, Bluesky to social links. |
| `features/forums.md` | Added time polls, drafts/scheduled publishing, emoji reactions, Discord bridge section, per-category Discord channels. |
| `features/events.md` | Added iCal feed, .ics download, series creation, one-step publish, template banner images. |
| `features/web-dashboard.md` | Replaced "Message Scheduler" with "Scheduler", removed "Holograms", added "Server Access" and "Wrapped". |
| `features/tickets.md` | Added `in_progress` status, Cloudflare Turnstile, staff visibility of member tickets. |
| `features/discord.md` | Added linked account role, forum-Discord bridge, new cron entries. |
| `features/applications.md` | Added minimum account age to eligibility rules. |
| `features/servers.md` | Added server access control section. |
| `installation.md` | Updated upgrading tip to be version-agnostic. |
| `admin/setup.md` | Removed version-specific "Upgrading to 2.2.0" link. |
| `admin/deployment.md` | Removed version-specific upgrade step notes, generalized upgrading link. |
| `admin/troubleshooting.md` | Fixed scope editing advice, updated version references. |
| `api/endpoints.md` | Removed version pinning, updated holograms permission reference. |
| `api/index.md` | Removed version pinning, updated interactive reference caution. |

**22 doc pages edited in total.**

### Pages checked and left unchanged

The following pages were read and found accurate: `features/profile.md`,
`features/badges.md`, `features/compass-sso.md`, `features/creator-content.md`,
`features/finance.md`, `features/forms.md`, `features/notifications.md`,
`features/pages-and-menus.md`, `features/rank-catalog.md`,
`features/resources.md`, `features/vault.md`, `features/punishments.md`,
`features/shop-directory.md`.

---

## Part 2: Code clarity (zander repo)

### Pass 1: Naming and local clarity

| File | Change | Reason |
|------|--------|--------|
| `api/common.js` | Renamed `isFeatureEnabled(isFeatureEnabled, ...)` parameter to `enabled` | Parameter name shadowed its own function name. |
| `api/common.js` | Simplified `isLoggedIn` from if/else to `return !!req.session.user` | Verbose conditional for a boolean check. |
| `api/common.js` | Removed `async` from `hashEmail`, collapsed to single-line chain | Never awaited anything; comments restated the code. |
| `api/common.js` | Fixed `setBannerCookie` comment "one second" to "2-second", `var` to `const` | Comment was wrong; `var` unnecessary. |
| `api/common.js` | Removed `async` from `expandString`, renamed `string` to `word`, `regexString` to `pattern`, `var` to `let` | Never awaited; `string` is confusing; `var` unnecessary. |
| `cron/cakeDayUserCheck.js` | `var` to `const` | No reassignment. |
| `cron/userCodeExpiryCron.js` | `var` to `const` | No reassignment. |
| `cron/bridgeCleanupCron.js` | `var` to `const` (two variables) | No reassignment. |
| `controllers/staffController.js` | Merged two imports from `databaseController.js` into one | Duplicate import from same module. |
| `controllers/financeController.js` | Merged two imports from `databaseController.js` into one | Duplicate import from same module. |

### Pass 2: Comments, structure, and flow

The second pass focused on verifying comments match code, checking for dead code
or stale references, and confirming consistent module structure.

**Findings: code is in good shape.** The major files (`databaseController.js`,
`apiKeys.js`, `configSettingsController.js`, `securityConfig.js`,
`rateLimiter.mjs`, `bridgeCommands.mjs`, `schedulerRunner.mjs`, `executor.mjs`)
are well-commented with accurate descriptions. The module pattern
(controller + service + route) is followed consistently.

**Noted but not changed:**
- `staffController.js:toAvatarUrl` duplicates `avatarHelpers.js:resolveAvatarUrl`
  with slightly different size parameters. Not changed because both are correct
  and refactoring would need test coverage verification across the views that
  use each.
- `api/internal_redirect/*.js` carry a valid TODO about eliminating self-call
  round trips. Left as is; it documents real tech debt.
- `api/routes/{report,server,user}.js` carry `// TODO: Update docs` comments
  referring to the OpenAPI spec. Left because the interactive API reference
  genuinely needs regeneration.

### Tests

All 175 test files, 1775 tests pass after edits.

---

## Summary

- **Documentation**: 22 pages updated, 13 checked and unchanged. Two full
  releases (2.3.0, 2.4.0) were undocumented; all version references were pinned
  at 2.2.0. All factual claims now match the v2.4.0 codebase.
- **Code**: Two passes completed. 10 edits across 6 files, all naming and local
  clarity improvements. No behaviour changes. All 1775 tests pass.
- **Flagged for separate review**: `toAvatarUrl` duplication between
  `staffController.js` and `avatarHelpers.js`.
