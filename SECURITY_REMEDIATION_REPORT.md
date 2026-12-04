# Security remediation report — 4 December 2026 (WIB)

## Executive summary

Implemented backend controls for all seven findings without deploying, pushing commits, or changing configured-database records. The configured database was audited read-only: no duplicate active birthday assignments or missing/unreserved active assignments were found. **Three legacy banners fail the new redirect policy and require an approved manual correction before release.**

Verification: `npm run lint`, `npm test` (125 tests), `npx prisma validate`, and `git diff --check` pass. All 81 migrations applied to disposable PostgreSQL 16. Twelve additional real PostgreSQL integration/concurrency tests pass. External Runchise/Qontak effects were mocked in those tests; database operations and concurrency were real.

## Findings, root causes, and changes

| Finding | Status | Root cause and implemented control |
|---|---|---|
| SEC-02 | Fixed | Session reads omitted account status; updates did not consistently revoke sessions. Reads now enforce User.status and explicit blocked Customer states; status/role changes revoke sessions transactionally, with database triggers covering CRM synchronization and concurrent session issuance/renewal. Invalid cookies receive 401 `SESSION_INVALID` and are cleared. Inactive login returns 403 `ACCOUNT_INACTIVE`. |
| SEC-05 | Fixed | Voucher selection occurred outside the reservation transaction; claims used destructive compensation. Selection and conditional active/unclaimed reservation now share a transaction, with three bounded attempts and a partial unique index. Claim and redemption creation are atomic, use the WIB year and 24-hour deadline, and never delete entitlement records on failure. Conditional expiration cannot release a claimed voucher. Remote expiration failures are reported and retried on later worker runs. |
| SEC-06 | Partially Fixed | Arbitrary strings and independent partial fields allowed unsafe destinations. Shared URL validation covers creation and effective merged updates under a transaction lock. HTTPS, credential-free external URLs and same-origin absolute application paths are enforced, with decoded-form checks and optional exact domain allowlisting. Three existing invalid records remain unchanged by instruction. |
| SEC-08 | Fixed | Birthday terms lookup trusted a promo-code ID without checking its owner. Session user ID resolves the customer, then a pending/claimed birthday entitlement must link that customer and code. Wrong-type/missing/unowned objects return the same 404. Staff are excluded from this customer endpoint. The response omits internal Runchise IDs and voucher-management fields. |
| SEC-09 | Fixed | Raw errors, interpolated PII, serialized customer records and third-party bodies reached logs; some controllers returned raw server errors. Central allowlist logging discards arbitrary strings, nested bodies, headers, URLs, tokens and stacks. It retains static event identifiers, permitted internal IDs, counters, HTTP statuses and known error codes. Server errors return generic messages with matching error IDs. Maintenance scripts no longer dump error objects or SQL query snippets. |
| SEC-10 | Fixed (reference lifecycle only) | Random short plaintext references had no expiry or consumption gate. References now have 256-bit cryptographic randomness, authenticated expiry through their stored hash, and purpose/user/normalized-phone binding. Rotation replaces the hash; conditional consumption clears it and verifies the phone once. PostgreSQL rate limits apply to issuance and verification per user and phone. Concurrent verification triggers synchronization once. SEC-01 webhook authentication remains unresolved and is not established by these changes. |
| SEC-12 | Fixed | MIME labels were trusted and multipart fields were insufficiently bounded. Sharp detects format, safely decodes and re-encodes JPEG/PNG/WebP, removes metadata, rejects MIME mismatches/truncation, limits dimensions/pixels and rejects animation. Multipart and total request limits are enforced. |

“Fixed” describes controls verified in this branch, not a deployed production state. Production rollout and the legacy-banner corrections remain outstanding.

## Account and onboarding semantics

User.status is the administrative login gate (`active`/`inactive`). Customer.status is a nullable CRM field: `inactive`, `suspended`, and `deactivated` block access case-insensitively; null and other CRM values do not independently block onboarding. Phone verification is separate: an active user with an unverified phone can log in and request a fresh reference. Changing a phone clears verification and the reference and revokes sessions, but no longer makes the entire account inactive. Explicitly inactive legacy accounts require administrative review/reactivation; they are not automatically enabled.

Database triggers revoke sessions on any User role/status change or linked Customer status change, including remote-sync writes. Reactivation cannot restore deleted sessions. Ordinary role changes require login again. In-flight requests already authenticated before a change are not retroactively undone.

## Database changes and migration

`prisma/migrations/20261204000000_security_invariants/migration.sql` adds:

- A unique index on `UserBirthdayTreat.promo_code_id` only for `pending` and `claimed` rows. The existing `(customer_id, treat_year)` constraint remains. Expired unclaimed vouchers can be reused.
- User and Customer status-change session-revocation triggers.
- A Session insertion/update trigger that locks and checks account state, serializing issuance/renewal with deactivation.

Prisma 6 does not represent this partial index in its model declaration; a schema comment records the migration invariant. Preserve the custom SQL in future migrations; do not replace it with unconditional `@unique` or use `db push` as the deployment method.

No activation columns are required. `User.no_referensi` now stores a SHA-256 hash of purpose, user ID, normalized phone and the entire random reference (including expiry). Plaintext references exist only in the issuance response/message. Legacy short references are rejected without rewriting stored records. Active pending users request a new reference using `/send-otp` after login.

## Read-only legacy audit

`scripts/security-preflight.js` requires an explicitly supplied `SECURITY_AUDIT_DATABASE_URL`; it never mutates data or prints raw URLs/references. The audit against the configured database returned:

- Duplicate active assignments: **0**.
- Active assignments with missing/unreserved promo codes: **0**.
- Invalid banner IDs: **3**:
  - `f4f4fbb2-a361-40e1-beef-0218b9d616ef`
  - `2420324b-3b38-437c-937b-f3c60edfe348`
  - `771da000-a79a-4503-b482-241d1dc80edb`

The audit exited 1 intentionally because these legacy banners require remediation. Have the content owner inspect each record in the authorized admin interface, approve its intended destination, and explicitly replace it with an HTTPS external URL or `/application/path`; alternatively disable its redirect and clear the URL. Re-run the audit before release. Existing stored values and public responses have not been silently rewritten.

If duplicate active assignments appear before deployment, stop the migration. Export affected internal IDs, reconcile ownership and redemption history with business owners, and approve explicit corrections. Do not delete entitlements automatically. The unique-index creation deliberately fails on conflicts; a real database test confirms both duplicate records remain present.

## Configuration and frontend requirements

| Setting | Default / purpose |
|---|---|
| `ACTIVATION_TTL_MINUTES` | 15; positive numeric lifetime for newly issued references. |
| `BANNER_EXTERNAL_DOMAINS` | Unset allows valid HTTPS hosts. Comma-separated exact hostnames restrict external targets; no implicit wildcard/subdomain matching. |
| `SECURITY_AUDIT_DATABASE_URL` | Explicit read-only audit connection. |
| `SECURITY_TEST_DATABASE_URL` | Integration tests require localhost database named `crisbro_security`; never use a shared or production database. |

Rate limits reuse `RateLimitCounter`: 5 issuances and 10 verification attempts per 15 minutes, independently keyed by hashed user/phone identifiers. No new Redis requirement.

Activation keeps the three-line WhatsApp message and `No.ref:` marker, but references are now longer opaque strings. Frontends must not assume ten characters or persist them as permanent identifiers. Errors use `ACTIVATION_INVALID` (also consumed/rotated/legacy), `ACTIVATION_EXPIRED`, and `ACTIVATION_RATE_LIMITED`; Qontak acknowledgements remain HTTP 200 to avoid replay storms. Do not present SEC-10 as proof of phone ownership while SEC-01 remains open.

Birthday information remains at the existing route but is customer-only. It returns `promo_code_id`, `status`, `promo` (ID, name, status, channel, type, location/product IDs, terms), and `imageUrl`; removed fields include internal Runchise IDs, usage limits, claim flags and timestamps. Admin/marketing use their existing administrative promotion/redemption routes. No new public voucher endpoint was introduced.

Banner redirect errors return 422 `INVALID_REDIRECT_URL`. Partial edits validate the stored/incoming combination; editing an invalid legacy banner requires correcting its URL in that request. `disable` and `orderulang` still support empty URLs; nonempty URLs must be safe. HTTP and protocol-relative external URLs are no longer accepted.

Uploads retain the 2 MiB limit before and after re-encoding, with 8,192-pixel maximum width/height and 16 million pixels maximum. Single-frame JPEG/PNG/WebP remain supported. Animated files are rejected. Multipart limits: one file, 20 fields, 21 parts, 8 KiB per field, 100-byte field names, and total size 2 MiB + 192 KiB. Response MIME derives from decoded format. Existing stored image bytes are not migrated.

## Tests and actual results

- `npm run lint`: pass.
- `npm test`: 14 suites, **125 tests pass**.
- `npx prisma validate`: pass.
- `git diff --check`: pass.
- `prisma migrate deploy` against disposable PostgreSQL 16: **all 81 migrations applied**.
- `npm run test:security:postgres`: **12 tests pass**, with actual PostgreSQL transactions, locks, partial index and triggers. Tests cover multi-customer and same-customer allocation races, complete allocation rollback, claim contention and rollback without entitlement deletion, expiration/reuse, claim-versus-expiration, role/status revocation, session-creation versus deactivation, reference rotation/concurrent consumption/replay/expiry, per-user/phone quotas, and migration refusal on legacy duplicates.
- Unit regressions cover cross-customer authorization, merged banner updates, URL attack variants, activation binding, inactive sessions and cookie clearing, log redaction and generic error responses, real image decoding, MIME spoofing, truncation, pixel/size limits and multipart limits.

Initial runs exposed an old expiration mock expecting the previous transaction API and one rollback fixture that failed before entering its transaction. Both were corrected, then the full suites were rerun. No failing or skipped tests are being presented as passes. The configured-database preflight is still intentionally nonzero for the three banner records.

## Remaining risks and dependencies

- **Release gate:** manually remediate the three legacy banners and rerun the audit.
- **SEC-01:** Qontak webhook authentication is outside scope. An unauthenticated sender remains a risk; reference hardening does not authenticate the webhook.
- Live Runchise/Qontak delivery and the frontend were not exercised. Verify the longer reference in a staging WhatsApp flow and the reduced birthday response before rollout.
- Activation side effects run only after successful consumption. A process crash or delivery failure can omit a notification/sync; automatic replay intentionally does not repeat them. Recovery should use an explicit administrative sync, not replaying the activation reference.
- Runchise outages can delay remote voucher deactivation. Local status becomes inactive first; failed remote deactivations remain eligible for the next birthday worker run. Unclaimed release never releases a claimed voucher.
- Sharp requires native binaries for the deployment platform. Verify the Netlify/Linux build with the committed lockfile. Serverless hosting may buffer a request before route-level limits apply; retain platform request-size limits.
- Package installation reported 34 dependency audit findings (5 low, 19 moderate, 9 high, 1 critical) across the dependency tree. They were not automatically upgraded or claimed resolved by this scoped remediation.
- Logs intentionally omit arbitrary error messages/stacks. Troubleshooting uses static event IDs, safe error codes, HTTP status and internal correlation IDs.

## Deployment and rollback

1. Back up the database and record the current application build. Review this diff and the frontend changes above.
2. Run the read-only audit against the intended database, correct the three approved banner records, and require zero conflicts before proceeding. Repeat close to migration time.
3. Pause birthday jobs and account/session writes for the migration window. The index and triggers take locks. Apply `prisma migrate deploy` with the approved deployment credentials; no production migration has been run by this task.
4. Deploy the application and workers together with `npm ci` from the committed lockfile. Avoid mixed old/new activation code: old code must not issue/consume plaintext references after the transition.
5. Set optional domain/TTL configuration, resume jobs, and verify login/deactivation/reactivation, role changes, pending-phone resend, WhatsApp activation, birthday ownership/claim/expiration and image uploads in staging and the approved release smoke test.
6. If an index migration fails due to conflicts, keep jobs paused, inspect migration state, resolve approved conflicts, and use Prisma's reviewed failed-migration recovery procedure. Do not mark a failed migration applied without checking its objects.

Prefer a forward fix. For an emergency application rollback, retain the partial unique index and session triggers; they protect against the old allocator. Disable activation generation/verification during rollback so legacy plaintext handling cannot reappear. Never recreate deleted sessions. Fully removing the database controls reopens vulnerabilities and requires separate approval: drop the three named triggers before their functions, and drop the partial index only after stopping voucher writers. No such rollback was executed.

## Modified files

The following inventory includes implementation, logging-only integrations, tests, migration and this report.
- `SECURITY_REMEDIATION_REPORT.md`
- `package-lock.json`
- `package.json`
- `prisma/migrations/20261204000000_security_invariants/migration.sql`
- `prisma/schema.prisma`
- `scripts/backfill-sale-transaction-points.js`
- `scripts/db-unlock.mjs`
- `scripts/reset-queue.js`
- `scripts/security-preflight.js`
- `src/controllers/auth.controller.js`
- `src/controllers/birthday.controller.js`
- `src/controllers/qontak.controller.js`
- `src/index.js`
- `src/integration/qontak/qontak.integration.js`
- `src/jobs/customer-birthday/worker.js`
- `src/jobs/customer-sync/worker.js`
- `src/jobs/product-sync/worker.js`
- `src/jobs/push/worker.js`
- `src/lib/accountPolicy.js`
- `src/lib/activationRateLimit.js`
- `src/lib/activationReference.js`
- `src/lib/distributedCronLock.js`
- `src/lib/rateLimit.js`
- `src/lib/redirectUrl.js`
- `src/lib/safeLogger.js`
- `src/lib/saleWebhookQueue.js`
- `src/lib/salesTransactionSyncCoverage.js`
- `src/lib/serverError.js`
- `src/lib/validatedImage.js`
- `src/middleware/authMiddleware.js`
- `src/middleware/imageUpload.js`
- `src/routes/birthday.routes.js`
- `src/routes/runchiseWebhook.routes.js`
- `src/services/auth.service.js`
- `src/services/banner.service.js`
- `src/services/birthday.service.js`
- `src/services/customer.service.js`
- `src/services/emailVerification.service.js`
- `src/services/promo.service.js`
- `src/services/push.service.js`
- `src/services/redeemTransaction.service.js`
- `src/services/referral.service.js`
- `src/services/runchise.service.js`
- `src/services/saleTransaction.service.js`
- `src/services/session.service.js`
- `src/services/user.service.js`
- `src/utils/responseReuest.js`
- `src/validation/banner/banner-validation.js`
- `tests/birthday-expire.test.js`
- `tests/security-auth-middleware.test.js`
- `tests/security-controls.test.js`
- `tests/security-image-upload.test.js`
- `tests/security-postgres.integration.js`
- `tests/security-services.test.js`
