# Bug Hunter Findings Log

Review of `staging` vs `master` (53 commits, ~290 changed files)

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
