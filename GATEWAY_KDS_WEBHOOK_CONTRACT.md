# Gateway to KDS Webhook Contract

Status: Draft v1 for staging implementation  
Owner: KDS / Gateway integration teams  
Last updated: 11 November 2026 (Asia/Jakarta)

## 1. Purpose and scope

This contract defines event delivery from the central integration gateway to
the Kitchen Display System (KDS). It does not define the connection between
Runchise and the gateway.

The gateway must preserve the original event payload and deliver only event
types required by KDS.

## 2. Endpoint

Production endpoint:

```text
POST https://integrations.crisbar.id/webhooks/runchise
```

The production KDS backend is currently disabled. The gateway must not send
production events until the KDS team confirms that the endpoint is active.

The staging endpoint will be communicated separately after the KDS staging
receiver is available.

## 3. Required request headers

```http
Content-Type: application/json
X-Gateway-Event-Id: 550e8400-e29b-41d4-a716-446655440000
X-Gateway-Timestamp: 1794384000
X-Gateway-Signature: sha256=<lowercase-hex-hmac>
```

Requirements:

- `X-Gateway-Event-Id` must be globally unique and stable across retries.
- `X-Gateway-Timestamp` is a Unix timestamp in seconds representing the send
  attempt.
- `X-Gateway-Signature` authenticates the gateway and protects request
  integrity.
- KDS allows a maximum timestamp difference of 300 seconds.
- A retry uses the same event ID, a new timestamp, and a newly calculated
  signature.

## 4. Authentication and signature

No separate bearer API key is required. Authentication uses a shared HMAC
secret named `GATEWAY_KDS_WEBHOOK_SECRET`.

The KDS team generates and owns separate secrets for staging and production.
Each secret must contain at least 32 cryptographically random bytes. Secrets
must be exchanged through an approved private channel or secret manager and
must never be committed to source control, placed in tickets, or posted in a
group chat.

Create the signing input using the exact UTF-8 request body bytes:

```text
<timestamp>.<event_id>.<raw_request_body>
```

Calculate the signature as follows:

```text
hex(HMAC-SHA256(GATEWAY_KDS_WEBHOOK_SECRET, signing_input))
```

Send the result with the `sha256=` prefix:

```text
X-Gateway-Signature: sha256=abcdef0123456789...
```

KDS verifies the signature using constant-time comparison. JSON must not be
parsed and serialized again between signature calculation and transmission,
because changes to whitespace or property order change the raw body and make
the signature invalid.

## 5. Request body

The gateway must preserve the event body in this form:

```json
{
  "type": "sale_transaction",
  "event": "created",
  "time": "2026-11-11T10:00:00Z",
  "data": {
    "id": 123456,
    "location_id": 4564,
    "invoice": "F-123456",
    "sale_details": [],
    "payments": []
  }
}
```

The `data` object may contain additional properties. The gateway must not
remove unknown properties or reject an event solely because additional
properties are present.

Required root properties:

| Property | Type | Description |
| --- | --- | --- |
| `type` | string | Resource/event family |
| `event` | string | Lifecycle event name |
| `time` | ISO-8601 UTC string | Original event time |
| `data` | object | Complete original resource data |

## 6. Events routed to KDS

The gateway routes only these events to the KDS consumer queue:

| Type | Events | KDS purpose |
| --- | --- | --- |
| `sale_transaction` | `created`, `void`, `refund` | Create/update POS orders and remove voided/refunded orders from the active board |
| `order` | `in_progress`, `completed`, `cancelled` | Track online marketplace order lifecycle |
| `external_order` | `cancelled` | Cancellation fallback when no equivalent `order.cancelled` event exists |

Other event types are outside this KDS contract.

## 7. Idempotency and event ordering

- KDS deduplicates requests using `X-Gateway-Event-Id`.
- The gateway must use the same event ID for every retry of the same event.
- A duplicate event is treated as successfully delivered and must not create a
  second order.
- The gateway must preserve event order for events that refer to the same
  transaction/order identity.
- The original `time` value must not be replaced with the retry time.

## 8. HTTP responses

| Status | Meaning | Gateway action |
| --- | --- | --- |
| `202 Accepted` | Event durably stored by KDS | Mark delivery successful |
| `200 OK` | Duplicate event already stored | Mark delivery successful |
| `400 Bad Request` | Invalid JSON or required fields missing | Do not retry automatically; send to dead-letter queue |
| `401 Unauthorized` | Invalid/expired timestamp or signature | Do not retry continuously; alert and send to dead-letter queue |
| `413 Payload Too Large` | Payload exceeds receiver limit | Alert and send to dead-letter queue |
| `429 Too Many Requests` | KDS temporarily throttling | Retry with backoff |
| `500` / `503` | Temporary KDS failure | Retry with backoff |
| Network timeout | Delivery result unknown | Retry using the same event ID |

A successful response means the event is durably stored, not necessarily that
all downstream order processing has completed.

Example accepted response:

```json
{
  "ok": true,
  "accepted": true,
  "event_id": "550e8400-e29b-41d4-a716-446655440000"
}
```

Example duplicate response:

```json
{
  "ok": true,
  "accepted": false,
  "duplicate": true,
  "event_id": "550e8400-e29b-41d4-a716-446655440000"
}
```

## 9. Retry requirements

- The gateway stores an event before its first delivery attempt.
- Retry temporary failures using exponential backoff with jitter.
- A suggested sequence is 5 seconds, 30 seconds, 2 minutes, 10 minutes, and
  30 minutes, then every 30 minutes according to the agreed retention period.
- Exhausted or permanent failures are retained in a dead-letter queue.
- The gateway must provide an authorized mechanism to replay a dead-letter or
  previously delivered staging event.

## 10. Cutover and stale events

- Staging/dummy events must never be delivered to production KDS.
- A production cutover timestamp must be agreed before enabling delivery.
- Historical events from the KDS outage must not be replayed as active orders.
- Historical recovery, if required, is performed through a separate backfill
  process and must not affect outlet service time.

## 11. Staging handoff required from the gateway team

Before KDS implementation can be validated, provide:

1. The gateway staging sender URL or replay mechanism.
2. One complete actual payload for `sale_transaction.created`.
3. Actual payloads for `sale_transaction.void` and `refund`, when available.
4. Actual payloads for `order.in_progress`, `completed`, and `cancelled`.
5. Confirmation of the final header and signature implementation.
6. The staging shared secret through an approved private channel.
7. A way to inspect delivery status, retry count, and dead-letter events.

## 12. Acceptance tests

The staging integration is accepted only after verifying that:

- A valid request is accepted and creates one KDS order.
- An invalid signature returns `401` and creates no order.
- An expired timestamp returns `401` and creates no order.
- Resending the same event ID does not create a duplicate order.
- A temporary KDS failure causes a gateway retry.
- `void`, `refund`, and `cancelled` remove the relevant order from the active
  board without creating invalid service-time data.
- A completed order is not reopened by an older or retried active event.
- Events are routed to the correct outlet.

