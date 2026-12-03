# Promo API

All promo routes require authentication and the `admin` or `marketing` role.
Paths below are relative to the application's API prefix.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/promos` | Paginated local list |
| GET | `/promos/:promo_id` | Local detail, including stored codes |
| POST | `/promos` | Create in Runchise and synchronize locally |
| POST | `/promos/:promo_id/promo-codes/generate` | Generate additional codes and synchronize locally |
| PATCH | `/promos/:promo_id` | Update in Runchise and synchronize locally |
| PATCH | `/promos/:promo_id/activate` | Activate and refresh from Runchise |
| PATCH | `/promos/:promo_id/deactivate` | Deactivate and refresh from Runchise |
| POST | `/promos/sync/:runchise_id` | Recover local synchronization without creating or updating the remote promo |

`promo_id` is a local UUID. `runchise_id` is a positive integer from Runchise.

## Response contract

Create, detail, update, status changes, and sync use the existing create response shape:

```json
{
  "success": true,
  "message": "Promo retrieved successfully",
  "data": {
    "promo": { "promo_id": "local-uuid", "runchise_id": 42, "status": "active" },
    "promo_rule": {},
    "promo_reward": {},
    "promo_codes": []
  }
}
```

List returns `data: { data: [<same item shape>], meta: { page, limit, total, total_pages } }`.
List items omit `promo_codes` to avoid loading all codes on each list request.
Missing rule/reward relations are `null`. Rule `order_types` and
`maximum_qty_applied_to_products` remain JSON strings matching the current database schema.

**Compatibility:** list/detail previously returned flat promo fields and camelCase
relations. Consumers must now read `item.promo`, `item.promo_rule`, and
`item.promo_reward`. Status endpoints now return the synchronized detail object.

## Local-only fields

`promo_type` (`general_promo`, `loyalty_promo`, or `birthday_promo`, required on create) and
`terms_conditions` (string, defaults to `""`) are stored only in the local database.
They are removed from the payload before it is sent to Runchise. An update that
contains only these fields does not call Runchise. Sync and status changes keep the
stored values; a promo first saved through `POST /promos/sync/:runchise_id` gets the
database defaults (`loyalty_promo`, `""`) until it is updated.

For `birthday_promo`, create and update enable
`promo_reward_attributes.get_product_allow_multiple` when the supplied
`get_product_ids` / `reward_products` contain more than one distinct reward
product, even if the client sends `false`. All supplied reward IDs, quantities,
and `reward_product_condition` are preserved. Updates use the supplied
`promo_type`, falling back to the stored type when omitted. Partial updates
without reward products do not inject reward settings. `loyalty_promo` remains
limited to one product.

## Recovery and consistency

All remote reads and response validation finish before the local write transaction.
Promo, rule, reward and all returned codes commit together or roll back together.
Codes absent from the remote response are retained; absence is not treated as deletion.
New codes are inserted in batches of 100, and existing code fields are updated.

A failed sync returns HTTP 502 with structured `message`:

```json
{
  "message": {
    "code": "PROMO_SYNC_FAILED",
    "message": "Sinkronisasi lokal gagal; ulangi hanya sinkronisasi menggunakan runchise_id, jangan ulangi create atau generate promo code",
    "runchise_id": 42
  },
  "error_id": "request-error-id"
}
```

Recover with `POST /promos/sync/42`. Repeating this operation updates the same local
promo via its unique Runchise ID. Fix missing local locations before retrying when
location mapping fails. Validation/database errors remain available in the server-side
Error `cause` chain.

Remote mutations cannot be rolled back by a local transaction. Do not retry POST
create automatically: no upstream idempotency contract has been verified. If an
upstream timeout occurs before its ID is received, inspect Runchise before retrying.
Concurrent remote modifications can still race with synchronization; explicit sync
refreshes the current remote state.

The read adapter expects `GET /promos/:runchise_id` to return `{ promo: ... }` with
locations, rule and reward, and the codes endpoint to return `{ promo_codes: [...] }`.
These contracts must be integration-tested against Runchise. Code-list pagination
has not been verified; only codes returned by the current adapter are synchronized.

Response dates support `DD/MM/YYYY`, `YYYY-MM-DD`, or ISO timestamps with a timezone.
Date-only values are stored at UTC midnight. Invalid calendar dates, missing required
arrays, missing local locations, and invalid numbers fail validation before writing.
Explicit null product arrays become empty arrays; omitted required arrays are rejected.

## Local verification

Run `npm test -- --runTestsByPath tests/promo-products.test.js` for product payload
regressions. These tests mock Runchise and Prisma; they verify outgoing service
payloads, not live Runchise persistence.

## Generate codes separately

```http
POST /promos/:promo_id/promo-codes/generate
Content-Type: application/json

{ "total_code": 10 }
```

Use the local promo UUID. `total_code` is required and must be a JSON integer
between 1 and 1000. Unknown body fields are rejected. The promo must already have
`use_promotion_code: true`; otherwise the endpoint returns 409. Invalid input
returns 422 and an unknown local promo returns 404.

The existing generator creates 7-character codes with `maximum_usage: 1` and
submits them to Runchise. The endpoint then refreshes the promo and stored codes,
returning HTTP 201 with the detail response shape. `promo_codes` contains the
stored codes, including pre-existing ones, rather than only the newly generated batch.

Create/update services do not call `generatePromoCode`. They still synchronize
codes from Runchise. Existing Runchise create/update payload options, including
remote automatic-generation settings, are forwarded unchanged.

If generation succeeds but synchronization fails, recover through
`POST /promos/sync/:runchise_id`; do not repeat generation, which would create another
batch. An upstream timeout also has an uncertain result and must not be retried blindly.

## General promo configuration and customer claims

Admin/marketing endpoints:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/promos/general` | List only general promos, with the same pagination as `/promos` |
| POST | `/promos/general` | Create a general promo; `promo_type` may be omitted |
| PATCH | `/promos/general/:promo_id` | Update an existing general promo only |

The existing `/promos` create/update endpoints also support the same configuration
when the effective type is `general_promo`. `GET /promos` now supports a
`promo_type` query filter. Detail, activation, deactivation, sync, and code generation
continue to use the existing `/promos/:promo_id` endpoints.

General promos use `discount_percentage` with `discount_is_percentage: true` and
`discount_amount` greater than 0 and at most 100. Product/category selection arrays
must be empty or omitted. Converting another promo type to general clears its
previous product restrictions and local loyalty-product links.

Optional minimum purchase uses `promo_rule_attributes.total_min`, forwarded to
Runchise and stored in `PromoRule.total_min`. Accepts a nonnegative number or
numeric string. Omit on create for no minimum; omit on PATCH to preserve the
existing setting. Send `null` or `0` to remove the minimum. This is a condition
for using the voucher at checkout, not for claiming it. Admin responses and
customer promo listings expose `promo_rule.total_min` (numeric string or null);
voucher history/detail exposes `promo.promo_rule.total_min`.

Example PATCH to set a minimum purchase of 50000:

```json
{ "promo_rule_attributes": { "total_min": 50000 } }
```

Deployment also requires migration `20261202090000_promo_rule_total_min` and
Prisma client generation. Sync existing promos to retrieve their remote minimum.

Three local-only configuration fields are available:

- `user_max_claim`: positive JSON integer, required on create or conversion to
  general. Total successful claims per customer for this promo, across all codes;
  not a daily limit. Used/expired vouchers still count. Lowering the limit below
  previous claim counts blocks further claims without revoking existing vouchers.
- `is_free_claim`: boolean, defaults to `true` for a new general promo. Explicit
  `false` enables point-based claiming.
- `claim_point_cost`: nonnegative JSON integer, database default `0`. Must be
  positive when `is_free_claim=false`. When free, the charged amount is always 0;
  a configured price may be retained for a later switch to paid claims.

Example create (replace `owner_location_id` with a synced Runchise location ID):

```http
POST /api/promos/general
Content-Type: application/json

{
  "name": "Diskon umum 20%",
  "channel": "pos",
  "goal": "increase_average_sale",
  "start_date": "02/12/2026",
  "end_date": null,
  "owner_location_id": 1,
  "promo_schedules": null,
  "user_max_claim": 2,
  "is_free_claim": true,
  "promo_rule_attributes": {
    "use_promotion_code": true,
    "promotion_code_usage_type": "single",
    "promotion_code_source": "random",
    "promotion_code_number_of_generated_code": 100,
    "promotion_code_maximum_usage": 1
  },
  "promo_reward_attributes": {
    "template": "discount_percentage",
    "discount_is_percentage": true,
    "discount_amount": 20
  }
}
```

Change the configuration at any time:

```http
PATCH /api/promos/general/:promo_id
Content-Type: application/json

{ "user_max_claim": 3, "is_free_claim": false, "claim_point_cost": 50 }
```

Omitted fields are preserved on PATCH and sync. Configuration fields are never
forwarded to Runchise. Historical `points_spent` does not change when the price is
edited. Promo codes must be enabled and available for customer claims.

Customer endpoints (login with customer role):

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/redeem-transactions/general-promos` | Active general promos with `claimed_count`, `remaining_claims`, `points_required`, and `can_claim` |
| POST | `/redeem-transactions/general` | Claim with body `{ "promo_id": "local-promo-uuid" }`; verified phone required |
| GET | `/redeem-transactions/me` | Claim history, including general vouchers |
| GET | `/redeem-transactions/me/:redeem_transaction_id` | Owned voucher detail |

The listing accepts `page`, `limit`, and `sort_order`. It never exposes unclaimed
voucher codes. `can_claim` reflects quota, stock, and price configuration; actual
claim also checks the customer's Runchise linkage, verified phone, and point balance.

A claim records `redeemed_type: "general"` on `RedeemTransaction`, links the
customer to a code belonging to the promo, and snapshots the charge in
`points_spent`. The response includes the voucher code, `promo_id`,
`user_max_claim`, `claimed_count`, `remaining_claims`, and `remaining_points`.
Client-supplied customer IDs, limits, and costs are rejected by the claim endpoint.

The server locks the customer/promo pair inside the database transaction before
counting claims, and locks promo configuration against concurrent admin changes.
Reaching the limit returns 409. Code assignment uses a conditional update to avoid
issuing the same code twice. Paid claims reuse the loyalty point-deduction and
compensation flow; confirmed failures release the code, refund local points and
remove the transaction, restoring quota. Ambiguous remote deductions keep the
transaction for reconciliation. Free claims do not call the point-adjustment API.

Deployment requires the pending `20261202063535_add_promo_column_user_max_claim`
and new `20261202080000_general_promo_claim` migrations, then Prisma client
generation. The new migration adds the configurable point cost and the `general`
redeem enum value. Existing general promos must have their claim limit and free/paid
configuration set before customer claiming is enabled.
