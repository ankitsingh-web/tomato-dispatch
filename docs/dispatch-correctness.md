# Dispatch correctness walkthrough

This guide is a companion to the architecture description and integration tests. It explains how to reproduce the important correctness checks on an isolated local database, what success looks like, and which source files implement each guarantee. It does not require changes to the deployed application.

## Reproduce the integration tests

Follow the [local setup instructions](../README.md#quick-start). With PostgreSQL and Redis running, execute:

```bash
RUN_DB_TESTS=true RUN_INTEGRATION_TESTS=true npm test
```

Use disposable local test fixtures rather than running the full suite against the hosted database. The test suite starts its own HTTP listener and dispatch worker, provisions synthetic actors and shortens the offer timeout to three seconds so the expiry race is reproducible. The normal deployment timeout remains 30 seconds.

The main concurrency scenario is in [dispatch.integration.test.ts](../tests/dispatch.integration.test.ts). Its assertions are the reference for expected behavior, not a new benchmark.

## Scenario 1 — Parallel checkout retries

Send 12 concurrent authenticated requests to `POST /api/orders` with the same customer, identical JSON body and identical Idempotency-Key. Expect exactly one HTTP 201, the remaining successful retries to return HTTP 200 and all responses to refer to the same order ID. Reuse the key with a different total and expect HTTP 409.

Why this works: PostgreSQL enforces a unique customer/key pair. The order route compares a normalized request hash and handles a uniqueness conflict within its transaction. The caller does not need to know whether an earlier request committed before its network connection failed.

Source: [order router](../src/modules/orders/router.ts), [initial schema](../migrations/001_initial.sql).

## Scenario 2 — Payment before restaurant acceptance

Before sending a payment event, attempt the ACCEPTED transition and expect HTTP 409. Send a forged payment signature and expect HTTP 401. Sign the exact raw webhook body using the configured evaluation secret, then submit it; expect HTTP 200. Resend the same event ID with the valid signature; expect HTTP 409 with no duplicate payment state change. The restaurant can now accept and mark the order READY.

Source: [payment router](../src/modules/payments/router.ts), [order router](../src/modules/orders/router.ts).

## Scenario 3 — Nearest rider, expiry and simultaneous acceptance

1. Provision two riders with capacity one near the restaurant. Send fresh locations; place the first rider closer to the pickup point.
2. Create and pay an order, then mark it READY. Poll each rider's offers endpoint; the first rider should receive the offer before the second, assuming both are otherwise eligible. Do not expect dispatch to run inside the status request.
3. Leave the first offer unaccepted until it expires. Maintain both heartbeats by pinging every five seconds. Poll for the next rider's offer. At the normal deployment timeout, allow 30 seconds plus worker scheduling time.
4. Attempt to accept the expired first offer; expect HTTP 409.
5. Submit ten concurrent accept requests for the second rider's same valid offer. The accepted assignment is idempotent: all successful retries return the same order and the rider's active load increases only once.
6. Confirm the first rider cannot mark the order PICKED_UP. The assigned rider can pick up and deliver. Delivery releases its active slot.

The worker selects nearby riders from Redis GEO, then locks the order and creates an offer only after reserving capacity in PostgreSQL. The unique partial indexes prevent multiple pending or accepted offers per order. Acceptance transfers the reservation into an active load and sets the order's rider in the same transaction. It rechecks the deadline using the database clock after acquiring the rider lock. An exception rolls back the slot transfer as well.

Source: [dispatch service](../src/modules/dispatch/service.ts), [queue worker](../src/workers/dispatch.ts), [initial schema](../migrations/001_initial.sql).

## Scenario 4 — Concurrent READY orders and capacity

Provision an isolated rider with capacity one and create eight paid orders near its restaurant. Mark them READY concurrently while sending location updates. Accept its available offer. The integration test asserts the sum of reserved and active load is one and exactly one of those orders is assigned to that rider. Other orders remain eligible for future dispatch as capacity becomes available.

For a capacity-two rider, the bound becomes two; pending offers count toward the same limit as active assignments.

## Scenario 5 — Live tracking and grounded support

Once the order is assigned and picked up, open the authorized SSE stream at `GET /api/orders/:id/track`. The initial tracking event includes PICKED_UP and the ETA fields. Send a fresh location from the assigned rider and observe a later event containing the new coordinates. Ask `POST /api/support/ask` about that order using the customer's token: its returned order context must match the current database state.

The ETA is an approximation rather than traffic-aware routing. The default support mode selects a read-only tool locally and renders factual fields, with optional Gemini selection when configured. It does not generate an order status from unsupported assumptions.

## Read-only consistency checks

After a local test run, the following SQL statements can help inspect durable invariants. Each query should return zero rows. Run them using authorized database access; they do not modify data.

Check the capacity bound:

```sql
SELECT id, capacity, active_load, reserved_load
FROM riders
WHERE active_load < 0
   OR reserved_load < 0
   OR active_load + reserved_load > capacity;
```

Check for duplicate accepted offers:

```sql
SELECT order_id, COUNT(*) AS accepted_offers
FROM rider_offers
WHERE status = 'ACCEPTED'
GROUP BY order_id
HAVING COUNT(*) > 1;
```

Check that rider counters match durable active assignments and pending reservations:

```sql
WITH active AS (
  SELECT rider_id, COUNT(*) AS total
  FROM orders
  WHERE rider_id IS NOT NULL AND status IN ('READY', 'PICKED_UP')
  GROUP BY rider_id
), reserved AS (
  SELECT rider_id, COUNT(*) AS total
  FROM rider_offers
  WHERE status = 'PENDING'
  GROUP BY rider_id
)
SELECT r.id, r.active_load, r.reserved_load,
       COALESCE(a.total, 0) AS expected_active,
       COALESCE(p.total, 0) AS expected_reserved
FROM riders r
LEFT JOIN active a ON a.rider_id = r.id
LEFT JOIN reserved p ON p.rider_id = r.id
WHERE r.active_load <> COALESCE(a.total, 0)
   OR r.reserved_load <> COALESCE(p.total, 0);
```

These checks complement the worker's database constraints and tests. They do not on their own establish live availability or response-time guarantees. See [evaluation readiness](evaluation-readiness.md) for hosting and cold-start guidance.
