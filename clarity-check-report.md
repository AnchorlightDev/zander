# Clarity Check Report

Checked: Zander repo (staging branch, v2.4.0) cross-referenced against the
ALD docs site (anchorlight.dev/docs/products/zander).

## Part 1: Documentation

### Corrections made in this repo

| File | What was wrong | Fix |
|---|---|---|
| README.md | Version badge said **2.2.0**; package.json is 2.4.0 | Updated to 2.4.0 |
| README.md | Quick Start said `http://localhost:3000`; app.js defaults to port **8080** | Changed to 8080 |
| README.md | Docs table linked to "Upgrading to 2.2.0" (pins a stale version) | Changed to "Upgrading" |
| SETUP.md | Referenced "Upgrading to 2.2.0" | Changed to "Upgrading" |
| CLAUDE.md | `npm run prod` described as "larger heap, experimental JSON modules"; the actual script is `node --max-old-space-size=512 app.js` (a 512 MB *cap*, and no experimental flag) | Corrected to "production start (app.js with a 512 MB heap cap)" |
| CLAUDE.md | Architecture section had no mention of `services/` or `admin/` directories | Added services layer to the module pattern section; noted admin scripts |
| .env.example | `MINEMONITOR_BASE_URL` and `MINEMONITOR_CONNECTION_TOKEN` duplicated (lines 121-122 and 136-137) | Removed the duplicate block; kept the first occurrence and the `MINEMONITOR_DATE_FORMAT` line |

### ALD website discrepancies (need external updates)

The ALD docs site (anchorlight.dev) is a separate repo and cannot be fixed here.
Every item below is a drift between the published docs and the current codebase.

**Version**
- The ALD overview page says **2.2.0**. The codebase is at **2.4.0** with two
  major releases (2.3.0, 2.4.0) since the docs were last regenerated. Many
  features, permission nodes, API endpoints and env vars documented below are
  absent from the site.

**Permissions page**
- Lists `zander.web.holograms`, which was **removed in 2.3.0** (holograms
  merged into announcements; `zander.web.announcements` now covers them).
- Missing nodes added in 2.3.0: `zander.web.mcp`, `zander.web.wrapped`,
  `zander.web.server.access`, `zander.web.webstore.manage`,
  `zander.web.reports.manage`, `zander.forums.schedule`,
  `zander.forums.category.manage`.
- The "Discord Commands" group on the ALD page is narrower than the registry.
  `zander.discord.forcelink` and `zander.discord.lpaudit` were added to the
  dashboard checklist in 2.2.1 but may still be missing from the page.
- Recommendation: regenerate with `node scripts/permissionsTable.mjs` and
  paste the output into the ALD permissions page, as the Contributing guide
  already says to do.

**API endpoints page**
- Lists the OpenAPI spec location as `github.com/ModularSoftAU/zander-web`.
  The actual repo is `github.com/AnchorlightDev/zander`.
- Missing endpoint groups from 2.3.0/2.4.0: scheduler (`/api/scheduler`),
  MCP (`/mcp`), announcement rework, forum bridge, forum time polls,
  webstore order emails, Printify webhooks.
- The interactive API reference (`/api-reference/zander-api`) is noted as
  not regenerated for 2.2.0; it is now two major versions behind.

**Installation page**
- Accurate for the web setup, but does not mention `OIDC_MCP_*` env vars
  (Claude connector) or `WEBSTORE_MONTHLY_GOAL_CENTS` added since 2.2.0.
- The `mvn` commands described match what README says. The page correctly
  warns that `mvn clean package` does not populate `agent/target/plugins/`.

**Overview page**
- "New in 2.2.0" section is frozen; 2.3.0 and 2.4.0 each added major
  features (unified scheduler, announcements rework, Wrapped, forum drafts,
  webstore rank variants, iCal exports, forum time polls, API rate limiting,
  Claude connector).


## Part 2: Code clarity

### Pass 1: Naming and local clarity

**api/common.js**
- Four doc comments were copy-paste errors from `setBannerCookie()`:
  - `hashEmail()` said "Sets two cookies..." (now: "Hash an email address
    with MD5 for use as a Gravatar identifier.")
  - `generateLog()` said "Sets two cookies..." (now: "Insert a staff audit
    log entry.")
  - `expandString()` said "Sets" with no description (now: "Expand a word
    into a regex that matches character substitutions.")
  - `removeHtmlTags()` said "Sets" with no description (now: "Strip HTML
    tags except anchor elements.")
- `isFeatureEnabled(isFeatureEnabled, res, lang)`: the parameter shadows the
  function name. This is a naming issue, not a bug, and renaming the
  parameter would touch 30+ call sites, so it is noted but left alone.

**controllers/databaseController.js**
- The four mysql2 pool blocks (primary, LuckPerms, QuickShop, Punishments)
  repeat identical patterns (~40 lines each) with the same inline comment
  about idle timeouts. Not a correctness issue, but a reader seeing the same
  comment four times has to verify each copy is identical. Left alone since
  extracting a helper would change the module's shape beyond a clarity edit.

### Pass 2: Comments, structure and flow

No further issues found on the second pass. The codebase is well-structured:
modules follow a consistent controller/service/route/view/api split, the
permission registry is authoritative and tested, the config layering is
documented accurately in CLAUDE.md after the fix above, and the security
comments in app.js, verifyToken.js and apiKeys.js are precise and correct.

### Flagged (not changed, not a clarity issue)

- `zander.web.voting` is declared in `zanderNodes.mjs` but nothing in the
  codebase checks it. The voting module was removed. This is dead code, not
  a clarity issue; removing a registry entry changes the ranks dashboard
  behaviour, so it is flagged for a separate decision.


## Summary

- **Passes over the code:** 2 full passes across all controllers, routes,
  lib, services, commands, cron and API modules.
- **Documentation touched:** README.md, SETUP.md, CLAUDE.md, .env.example,
  api/common.js (doc comments only).
- **Tests:** 175 test files, 1775 tests, all passing after edits.
- **ALD website:** 6 categories of drift documented above, all requiring
  updates in the ald-website repo (permissions regeneration, version bump,
  API endpoint refresh, new env vars, overview refresh, OpenAPI repo link).
- **Behaviour changes:** none. Every edit is documentation or comments only.
