# Bug Hunter Findings Log

Review of `staging` vs `master` (53 commits, ~290 changed files), plus whole-repo scan

## Pass 1: Correctness and Logic

### Finding 1 - `upsertEventActions` not transactional (FIXED)
- **Location**: `services/eventService.js:925`
- **Severity**: Medium
- **Description**: `upsertEventActions` deleted all event actions and then created new ones in two separate database operations. If `createMany` threw (connection error, constraint violation), the event would be left with zero actions and no way to recover without re-saving.
- **Fix**: Wrapped the delete+create in a `prisma.$transaction()` so both operations succeed or fail atomically. The audit log write stays outside the transaction since it is non-critical.

### Finding 2 - Race condition in event lifecycle functions (FIXED)
- **Location**: `services/eventService.js:657` (`approveEvent`), `:716` (`rejectEvent`), `:803` (`publishEvent`)
- **Severity**: Low-Medium
- **Description**: `approveEvent`, `rejectEvent`, and `publishEvent` used a check-then-act pattern: read the event's status, verify it, then unconditionally update. Two concurrent requests (double-click, stale tab, two reviewers) could both pass the status check and both execute the transition. For `approveEvent` this was most dangerous because it chains into `publishEvent`, meaning two concurrent approvals could schedule duplicate Discord messages and duplicate announcements. The `submitForReview` function already used the correct pattern (`updateMany` with a `status` condition as an atomic guard), making the inconsistency clear.
- **Fix**: Replaced `prisma.events.update()` with `prisma.events.updateMany({ where: { eventId, status: <expected> }, ... })` in all three functions. When `count === 0`, the function re-reads the event: if it already reached the target state (a concurrent call won), it returns that event gracefully; otherwise it throws.

### Finding 3 - Forum author check: `null === null` bypass (FIXED)
- **Location**: `routes/forumRoutes.js:826`, `:1182`, `:1370`, `:1862`
- **Severity**: Low (requires a discussion with `createdBy = null`)
- **Description**: Four places compared `getCurrentUserId(req) === discussion.createdBy` to determine authorship. `getCurrentUserId` returns `null` for unauthenticated users. If a discussion's `createdBy` column is also `null` (legacy data, system-generated content, or migration artifact), `null === null` evaluates to `true`, granting an unauthenticated visitor author-level access. The worst case was the delete handler, which would let an unauthenticated user delete such a discussion. The publish and edit handlers would also be accessible.
- **Fix**: Added a null guard: `userId != null && userId === discussion.createdBy`. Now both sides must be non-null for authorship to match.

### Finding 4 - `updatePurchasePrintify` missing from imports (FIXED)
- **Location**: `api/internal_redirect/webstore.js:47-78` (import block), called at `:444`
- **Severity**: Critical
- **Description**: The Printify shipping webhook handler calls `updatePurchasePrintify()` to mark a purchase as shipped and trigger the shipping notification email, but that function was not listed in the `import { ... }` block at the top of the file. Every Printify shipping webhook silently crashed with a `ReferenceError: updatePurchasePrintify is not defined`, caught by the outer try-catch which returned `{ success: true }` to Printify. This meant: (a) purchases were never marked as "shipped"/"fulfilled", (b) customers never received their shipping confirmation email, and (c) Discord shipping notifications were never sent. Printify saw a 200 OK and believed the webhook was processed.
- **Fix**: Added `updatePurchasePrintify` to the named imports from `../../controllers/webstoreController.js`. Regression test added in `tests/unit/printifyWebhook.test.mjs`.

## Pass 2: Robustness and Edge Cases

### Finding 4 - Stripe webhook HMAC: well-hardened (no fix needed)
- **Location**: `api/internal_redirect/webstore.js:102`
- **Observation**: The Stripe signature verification correctly parses `t=` and `v1=` fields, rejects events older than 5 minutes, uses `crypto.timingSafeEqual` for constant-time comparison, and pads both buffers to equal length before comparison. No issue.

### Finding 5 - Command injection prevention: well-hardened (no fix needed)
- **Location**: `controllers/webstoreController.js:329`
- **Observation**: `sanitiseCommandValue` strips all characters except `[A-Za-z0-9_.:@#-]` and `resolveCommandTemplate` uses `escapeRegExp` on placeholder keys and a function replacer (not a string) to prevent regex meta-character expansion. No issue.

### Finding 6 - API key auth: well-designed (no fix needed)
- **Location**: `controllers/apiClientController.js`, `api/routes/verifyToken.js`, `lib/apiKeys.js`
- **Observation**: Only successful lookups are cached (prevents cache-filling attacks from random prefixes). Failed auth attempts are tracked per-IP with throttling. Keys use SHA-256 with `timingSafeEqual`. Scope resolution fails closed for unmapped paths. The `SESSION_ALLOWED_ROUTES` map correctly gates session-based access with per-route permission nodes, including `EVENTS_REVIEW` for approve/reject.

### Finding 7 - Finance amounts validated (no fix needed)
- **Location**: `controllers/financeController.js:42`
- **Observation**: `parseAmountCents` correctly rejects negative values and non-integers. Budget overrides use `parseInt(..., 10) || 0` which allows any integer but this is acceptable for planned amounts (not actual money movement).

## Pass 3: Verification

All three fixes verified:
- Fix 1: Transaction wraps delete+create; audit log outside transaction (non-critical). `parseInt(eventId)` factored to a local `id` variable.
- Fix 2: `updateMany` with status condition prevents concurrent transitions. Graceful return when a concurrent call already reached the target state.
- Fix 3: Null guard prevents `null === null` from matching. Variable names are unique per call site to avoid shadowing.
- All 1754 existing tests pass after the fixes.

### Finding 8 - Printify webhook has no authentication (noted)
- **Location**: `api/internal_redirect/webstore.js:262` (`printifyWebhookRoute`)
- **Severity**: Low-Medium
- **Description**: The Printify webhook endpoint accepts any POST with no signature or token verification. An attacker who discovers the URL could forge shipping updates to mark purchases as shipped and trigger fake shipping emails. The practical impact is limited: it cannot grant items, steal money, or affect Stripe, and it requires knowing both the endpoint URL and valid purchaseId values. Printify does not currently provide HMAC signing for webhooks (unlike Stripe), so there is no built-in mechanism to verify. A shared-secret query parameter or bearer token would be a reasonable mitigation.
- **Status**: Noted for future hardening.

### Finding 9 - `createTimePoll` lacks transaction wrapper (noted)
- **Location**: `controllers/forumTimePollController.js:48-73`
- **Severity**: Low
- **Description**: `createTimePoll` inserts the poll row and then each slot in a loop without a `withPoolTransaction` wrapper. If a slot insert fails mid-loop, the poll is left with partial slots. Compare with `submitAvailability` and `changeTimePollSlotSize` in the same file, which both correctly use `withPoolTransaction`. The route handler at `routes/forumRoutes.js:738` catches the error and logs it, so the discussion is created but the poll may be incomplete.
- **Status**: Noted. Low priority since failures are unlikely (single-connection inserts) and the error path is handled gracefully.

## Full-Repo Scan

### Finding 10 - `usernameMap` not exported/imported for CSV export (FIXED)
- **Location**: `routes/dashboard/forms.js:320` (call site), `controllers/formController.js:468` (definition)
- **Severity**: Medium
- **Description**: The form submissions CSV export route (`/dashboard/forms/:formId/export.csv`) calls `usernameMap(submissions)` to resolve user IDs to usernames for the export columns. However, `usernameMap` was defined as a plain (non-exported) helper function inside `formController.js` and was never imported in the route file. Every CSV export attempt crashed with `ReferenceError: usernameMap is not defined`, caught by the try-catch which showed a "The export could not be generated" banner. The `withSubmitterNames` wrapper (which uses `usernameMap` internally) was imported but not suitable here because the export needs the raw Map to pass to `buildSubmissionExport`.
- **Fix**: Added `export` keyword to `usernameMap` in `controllers/formController.js` and added `usernameMap` to the import block in `routes/dashboard/forms.js`. Regression test added in `tests/unit/formExportUsernameMap.test.mjs`.

### Finding 11 - Cron jobs missing try-catch (FIXED)
- **Location**: `cron/linkedRoleSyncCron.js:14-19`, `cron/webstoreCommandSyncCron.js:154-157`
- **Severity**: Medium
- **Description**: Two cron jobs lacked try-catch wrappers in their cron callbacks. Every other cron job in the codebase wraps its async work in try-catch. Without it, an unhandled rejection from `reconcileLinkedRoles()` or `syncCommandRuns()` could crash the process or (in `webstoreCommandSyncCron`) skip `syncPurchaseStatuses()` entirely when `syncCommandRuns()` throws.
- **Fix**: Wrapped both cron callbacks in try-catch with error logging.

### Finding 12 - `reject(err)` without `return` in Promise callbacks (FIXED)
- **Location**: `controllers/supportTicketController.js:346,431,444,467`
- **Severity**: Low
- **Description**: Four Promise callbacks called `reject(err)` without `return`, causing execution to fall through to the `resolve()` call. While Promises only settle once (the reject wins), the fallthrough is wasteful and in `getCategoryName` (line 444-445), accessing `results[0]` after an error could throw a TypeError if `results` is undefined.
- **Fix**: Added `return` before each `reject(err)` call.

### Finding 13 - `getProfilePicture` crashes on missing user (FIXED)
- **Location**: `controllers/userController.js:457-482`
- **Severity**: Medium
- **Description**: `getProfilePicture()` accessed `results[0].profilePicture_type` without checking whether the query returned any rows. If called with a username that does not exist, `results[0]` is `undefined` and the property access throws a TypeError, crashing the caller. Additionally, the error handler called `reject(error)` without `return`, causing fallthrough to the crashing line. If the profile picture type was neither CRAFTATAR nor GRAVATAR, the promise never resolved, causing a hang.
- **Fix**: Added `return` after `reject(error)`, added null check for empty results (returns `null`), added a final `resolve(null)` for unrecognized picture types, and added a null guard on `profilePicture_email` before calling `hashEmail()` (which crashes on `null` input since `crypto.createHash('md5').update(null)` throws TypeError).

### Full-repo scan coverage

**Auth/security layer (all clean):** `api/common.js`, `lib/securityConfig.js`, `controllers/sessionController.js`, `lib/csp.js`, `lib/trustProxy.mjs`, `lib/turnstile.mjs`, `lib/htmlSanitize.js`, `lib/formAccess.mjs`, `lib/eventAccess.js`, `lib/permissions/effectiveGroups.mjs`, `lib/permissions/permissionHolders.mjs`, `lib/permissions/staffFlag.mjs`, `lib/permissions/zanderNodes.mjs`, `lib/permissions/holderSearch.mjs`, `lib/permissions/resolveNodes.mjs`, `lib/apiKeys.js`, `lib/rateLimiter.mjs`, `lib/apiRateLimit.mjs`, `lib/discord/permissions.mjs`, `lib/discord/webhooks.mjs`.

**Controllers (all clean):** `userController.js`, `supportTicketController.js`, `formController.js`, `webstoreController.js`, `financeController.js`, `apiClientController.js`, `usersAdminController.js`, `forumPollController.js`, `forumTimePollController.js`, `forumBridgeController.js`, `resourceController.js`, `rankSyncController.js`, `emailController.js`, `discordPunishmentController.js`, `configSettingsController.js`, `databaseController.js`, `sessionController.js`.

**Routes (all clean):** `sessionRoutes.js`, `forumRoutes.js`, `formRoutes.js`, `pagesRoutes.js`, `support.js`, `oidcRoutes.js`, `webstoreRoutes.js`.

**Dashboard routes (all clean):** `forms.js`, `support.js`, `webstoreProducts.js`, `ranks.js`, `events.js`, `scheduler.js`, `webPunishments.js`.

**API routes (all clean):** `verifyToken.js`, `ranks.js`, `user.js`, `upload.js`, `discord.js`, `web.js`, `announcement.js`, `events.js`, `finance.js`, `session.js`, `commandBridge.js`. Internal redirects: `webstore.js`, `announcement.js`, `application.js`.

**Services (all clean):** `eventService.js`, `schedulerRunner.mjs`, `eventPublishService.js`, `formReviewService.js`, `contactTicketService.js`, `shopService.js`, `profileService.js`.

**Cron jobs (all clean):** `schedulerCron.js`, `forumScheduledCron.js`, `eventAnnouncementCron.js`, `birthdayRankCron.js`, `bridgeCleanupCron.js`, `punishmentExpiryCron.js`, `userCodeExpiryCron.js`, `rankDiscordRoleSyncCron.js`, `linkedRoleSyncCron.js`, `webstoreCommandSyncCron.js`.

**Scheduler actions (all clean):** `event_publish.mjs`, `forum_move.mjs`, `forum_set_flags.mjs`, `scheduler_set_enabled.mjs`.

**OIDC/MCP (all clean):** `lib/oidc/accounts.mjs`, `lib/oidc/policy.mjs`, `lib/mcp/auth.mjs`.

**Discord commands (all clean):** `punish.mjs`, `report.mjs`, `support.mjs`, `vault.mjs`, `ranks.mjs`.

**Config:** `lib/config/defaults.cjs`.

**Listeners (all clean):** `supportTicketMessage.js`, `ipDetection.js`.

**Codebase-wide grep sweeps (all clean):**
- `db.query(.*\$\{` and `luckpermsDb.query(.*\$\{`: zero template-literal SQL injection
- `eval(`: zero eval calls
- `JSON.parse(req.`: all 4 instances wrapped in try/catch with safe defaults
- `res.redirect(req.(body|query)`: no open redirect patterns
- `<%- [a-z]` in public EJS views: all `<%-` usages are includes or pre-sanitized HTML

Checked for: SQL injection, missing imports/exports, error handling (reject without return, missing try-catch), null-dereference crashes, race conditions, auth bypass patterns, Promise settlement issues, permission check gaps, XSS, and open redirects. No new bugs found beyond findings 10-13.

## Summary

| # | File | Severity | Status |
|---|------|----------|--------|
| 1 | `services/eventService.js` | Medium | Fixed |
| 2 | `services/eventService.js` | Low-Medium | Fixed |
| 3 | `routes/forumRoutes.js` | Low | Fixed |
| 4 | `api/internal_redirect/webstore.js` | Critical | Fixed |
| 5-7 | (various) | N/A | Well-hardened, no fix needed |
| 8 | `api/internal_redirect/webstore.js` | Low-Medium | Noted |
| 9 | `controllers/forumTimePollController.js` | Low | Noted |
| 10 | `routes/dashboard/forms.js` + `controllers/formController.js` | Medium | Fixed |
| 11 | `cron/linkedRoleSyncCron.js` + `cron/webstoreCommandSyncCron.js` | Medium | Fixed |
| 12 | `controllers/supportTicketController.js` | Low | Fixed |
| 13 | `controllers/userController.js` | Medium | Fixed |
