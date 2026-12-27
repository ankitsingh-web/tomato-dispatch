# Tomato Dispatch

A food delivery backend built around asynchronous, proximity-based rider dispatch, transactional assignment and live order tracking.

## Quick start

Requires Node.js 22.18+ (Node 24 recommended), PostgreSQL 16+ and Redis 7+.

```bash
npm ci
cp .env.example .env
docker compose up -d
npm start
```

The API automatically applies the checked-in SQL migrations and starts the BullMQ worker. Dispatcher jobs are processed asynchronously in the same container, never inside the order-status HTTP request.

- API: http://localhost:3000
- Swagger UI: http://localhost:3000/docs
- OpenAPI JSON: http://localhost:3000/openapi.json
- Liveness: http://localhost:3000/health

Set random, unique JWT and payment secrets locally; do not use the example secrets in production. `ENABLE_EVAL_ACTORS=true` is required only for evaluator/simulator fixtures. Disable the endpoint for normal deployments.

## Stack and architecture

- Express + TypeScript, Zod input validation, HS256 JWTs and scrypt password hashing.
- PostgreSQL is the durable source of truth for orders, payment events, offers and rider capacity. Parameterized SQL and explicit transactions make lock order and constraints transparent.
- Redis GEO and heartbeat timestamps store the latest rider locations. No database write per ping.
- BullMQ handles dispatch and offer expiration; a transactional outbox makes the READY transition and dispatch request atomic. Publication is retried, and a reconciler detects stranded work.
- SSE streams authorized order snapshots on Redis Pub/Sub events; periodic refresh recovers from dropped events.
- Support routes a question to a read-only order-context tool and renders only verified database/Redis data.

```mermaid
flowchart TD
  C[Customer / Restaurant / Rider] --> API[Express API]
  API --> DB[(PostgreSQL)]
  API --> GEO[(Redis GEO)]
  DB --> PUB[Outbox publisher]
  PUB --> Q[BullMQ queue]
  Q --> W[Dispatch worker]
  W --> GEO
  W --> DB
  DB --> API
  API --> S[SSE tracking gateway]
  GEO --> S
  S --> C
  API --> A[Read-only support tool]
  A --> DB
  A --> GEO
```

## API contract

See the [API permissions and error reference](docs/api-permissions.md) for the role matrix, transition rules, machine-readable errors and client retry guidance.

All protected endpoints accept `Authorization: Bearer <token>`. The actor ID is taken from the signed JWT, not a client-supplied customer ID.

| Method | Path | Role / purpose |
|---|---|---|
| POST | /api/auth/register | Customer, restaurant or rider registration |
| POST | /api/auth/login | Issue JWT |
| POST | /api/eval/actors | Evaluator only, environment flag enabled |
| POST | /api/orders | Customer; requires Idempotency-Key |
| POST | /api/orders/:id/status | Authorized lifecycle transition |
| GET | /api/orders/:id | Order participants and admin |
| POST | /api/riders/:id/location | Rider's own location (admin allowed) |
| GET | /api/riders/:id/offers | Rider's pending, unexpired offers |
| POST | /api/riders/:id/offers/:offerId/accept | Atomic acceptance |
| GET | /api/orders/:id/track | Authorized SSE |
| POST | /api/payments/webhook | Signed provider webhook |
| POST | /api/support/ask | Authorized order support |

Errors are consistently `{"error":{"code":"ERROR_CODE","message":"Human-readable message"}}`; validation errors also include details. Expired offers, illegal transitions and idempotency conflicts return 409.

### Evaluation actors

```bash
curl -X POST http://localhost:3000/api/eval/actors \
  -H 'Content-Type: application/json' \
  -d '{"riders":2,"restaurants":1,"customers":1,"near":{"lat":28.61,"lng":77.21},"rider_capacity":2}'
```

Response contains `riders: [{id, token, capacity}]`, `restaurants: [{id, token}]`, `customers: [{id, token}]`.
Actors start at the provided coordinates; riders become online on their first location ping. For regular accounts, register/login; to bootstrap an admin, run `ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create-admin` locally with the database environment configured.

### Create an order

```bash
curl -X POST http://localhost:3000/api/orders \
  -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  -H 'Idempotency-Key: checkout-001' \
  -H 'Content-Type: application/json' \
  -d '{"restaurant_id":"RESTAURANT_UUID","total":249,"items":[{"name":"Pizza","quantity":1,"price":249}],"delivery_location":{"lat":28.62,"lng":77.22}}'
```

Order total is in currency units (up to two decimal places) and is returned as a number, not a string. If no delivery location is supplied the customer fixture's coordinates are used. If total is omitted it is calculated from item prices and quantities. The same customer/key and same normalized request returns the existing order; a changed payload with the same key returns 409. The evaluator is a mock checkout system; production menu prices would be computed exclusively from server-owned product data.

### Payment

The raw JSON body has this exact shape:

```json
{"id":"evt_123","type":"payment.succeeded","data":{"order_id":"ORDER_UUID","amount":249}}
```

Sign the exact bytes with HMAC-SHA256 using the configured webhook secret and the message `<unix seconds>.<raw body>`. Send header `X-Signature: t=<unix seconds>,v1=<hex digest>`. A five-minute clock tolerance rejects stale signatures. An already-processed event ID is rejected with 409 without changing payment state again; wrong signatures return 401. The amount must match the order total.

For the evaluator deployment **set PAYMENT_WEBHOOK_SECRET to the value supplied in the brief**, not the example secret. The simulator reads it from the environment.

### Order lifecycle

`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`.

- Restaurant (or admin) can accept only after payment succeeds and can then mark READY.
- Assigned rider (or admin) can mark PICKED_UP and DELIVERED.
- Customer can cancel while PLACED; restaurant/admin can cancel before pickup, releasing any reservation/assignment. Cancellation after pickup is forbidden. Refunds are outside this mock provider's contract.
- Assignment does not create a new order status; the order remains READY until pickup.
- An accepted offer is idempotent if the same rider retries; an expired or unavailable offer returns 409.

Example status body: `{"status":"READY"}`. Rider location body: `{"lat":28.61,"lng":77.21}`. The offer list response is exactly `{"offers":[{"offer_id":"...","order_id":"..."}]}`.

### Live tracking

```bash
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  http://localhost:3000/api/orders/$ORDER_ID/track
```

Each `event: tracking` contains one JSON snapshot with `order_id`, `status`, `payment_status`, `rider_id`, `rider_location`, `location`, `eta_seconds`, `eta_minutes` and timestamps. The initial snapshot is immediate; pings and status changes cause updates. Heartbeats/refresh every five seconds prevent silent stalls. Use a streaming HTTP client (native browser EventSource does not allow a custom Authorization header; use fetch instead). ETA is null until an online assigned rider has a location, and zero at delivery. ETA uses haversine distance, an urban road-distance factor, assumed average speed of 20 km/h and a two-minute pickup buffer; it is an approximation, not live traffic routing.

### Grounded support

`POST /api/support/ask` with `{"order_id":"ORDER_UUID","question":"Why is my order late?"}`.
The route calls `get_order_context` with the authenticated actor; it cannot answer with invented status or estimates. The response includes the current facts, a deterministic `delay_reason` (payment pending, preparing, awaiting rider, rider offline, in transit, etc.) and the tool trace. Free/no-key mode routes locally. Optionally set `GEMINI_API_KEY` and `GEMINI_MODEL` to enable Gemini structured function selection; only the supported read-only tool may be selected, and the API renders the factual answer itself. If the model is unavailable the local route still works. No customer/order location is sent to the model, but avoid placing personal data in the question text.

## Concurrency walkthrough

See the [dispatch correctness walkthrough](docs/dispatch-correctness.md) for reproducible race, expiry and capacity scenarios, source references and read-only SQL consistency checks.

- **Two dispatchers:** both lock the order with `SELECT ... FOR UPDATE`. The partial unique index on pending offers is an additional database guard. A rider row update reserves a slot only when `active_load + reserved_load < capacity`. The check constraint enforces this invariant independently.
- **Two accept requests:** lock the same order, validate the offer and reservation, then atomically move reserved load to active load, mark the offer accepted and set `rider_id`. The second retry of the same accepted offer returns the existing assignment without incrementing load; a different or expired offer cannot assign it.
- **Late accept:** compare the offer deadline to PostgreSQL's clock before and after acquiring the rider row lock. Expiry releases the reservation and queues another dispatch attempt. A recent failed rider is skipped when selecting the next offer.
- **Locations:** each ping uses one Redis transaction to write a GEO member, heartbeat timestamp and expiring latest-location value. At 60 seconds of silence the rider is ineligible. An atomic cleanup script removes old GEO members without racing fresh pings. Nearest candidates come from GEOSEARCH, then durable rider capacity is checked.
- **Failures:** the order/outbox transaction ensures READY cannot be committed without dispatch work. Publisher uses stable outbox IDs as BullMQ job IDs; handlers are safe on repeat. A periodic reconciliation repairs pending work after Redis/job failures. PostgreSQL remains authoritative.

## Testing

```bash
npm run typecheck
npm test
RUN_DB_TESTS=true RUN_INTEGRATION_TESTS=true npm test
```

Integration tests require PostgreSQL and Redis running, preferably on a disposable database. They check concurrent checkout, signed payment and replays, nearest-rider offer expiration, concurrent acceptance, capacity under multiple READY orders, SSE and support. The ten-way acceptance retry checks that rider load increases exactly once. Tests shorten offer timeout to three seconds; deployment uses 30 seconds.

### Load simulator

With evaluation fixtures enabled and the API running:

```bash
API_URL=http://localhost:3000 npm run simulate
SIM_RIDERS=100 SIM_ORDERS=300 SIM_DEADLINE_MS=120000 npm run simulate
```

The simulator provisions actors, sends locations every five seconds, creates and pays orders concurrently, marks them READY, polls and accepts rider offers, simulates short deliveries and checks duplicate IDs, assignments and capacity. It is synthetic traffic, not production load certification. It leaves completed evaluation orders in the database, so use disposable fixtures.

A local synthetic run against PostgreSQL 19 beta and Redis 7.2.7 completed 300/300 orders with 100 riders in 17.158 seconds, with peak observed rider load 2 and no detected double assignment. The seven unit/integration tests also passed. This does not establish hosted/free-tier throughput or a production SLA.

## Deployment

A Dockerfile, local Docker Compose and all-free Render blueprint are included. In Render, connect the public GitHub repository as a Blueprint and confirm that every resource shows the Free plan before deploying. The blueprint provisions a Node web service and a private Redis-compatible Key Value instance, with generated Redis connection string and JWT secret. Create a separate Neon PostgreSQL database on its free plan and supply both Neon connection strings and the evaluation payment secret when prompted. The blueprint does not provision an expiring Render PostgreSQL instance. No payment method or upgrade is necessary for the intended free evaluation setup; free workspace quotas must be available.

The free Render Key Value store is nonpersistent. The original Render Free Postgres resource, if already created, expires after 30 days and is no longer required by the blueprint. Export any needed data before expiration. This free configuration is intended for evaluation, not production. Set:

- `NEON_DATABASE_URL`, `NEON_DATABASE_URL_UNPOOLED`, `REDIS_URL` on the Render deployment (or `DATABASE_URL` for standalone PostgreSQL/local development)
- `JWT_SECRET` (random 32+ characters)
- `PAYMENT_WEBHOOK_SECRET` (evaluator's specified value)
- `ENABLE_EVAL_ACTORS=true` during evaluation, then false
- `OFFER_TIMEOUT_SECONDS=30`, `RIDER_OFFLINE_SECONDS=60` (defaults)
- optional Gemini credentials/model, only within the chosen free quota

### Configuring Neon PostgreSQL

Keep the existing API service and Redis instance. In the Neon console, choose your project, branch, database and role, then copy the PostgreSQL connection string with pooling enabled. Copy the second string with pooling disabled (direct connection). In the Render web service's Environment settings, add both variables together:

- `NEON_DATABASE_URL`: pooled Neon PostgreSQL connection string (application queries).
- `NEON_DATABASE_URL_UNPOOLED`: direct Neon PostgreSQL connection string (startup migrations).

Preserve the TLS parameters provided by Neon and never commit these credentials. The Neon pair takes precedence over the original `DATABASE_URL`; without it, the original Render/local configuration still works. Deploy the service and verify `/health` and a fresh evaluation flow. The application applies its checked-in migrations to a new database at startup, but does not copy existing rows. Back up/transfer existing data if necessary. The old Render database definition has been removed from the blueprint without deleting the original database. The API URL stays unchanged. Neon free-tier quotas and provider availability still apply. The connection override and direct-migration path passed all 10 local backend tests using PostgreSQL and Redis; the hosted Neon deployment also passed a one-rider, one-order simulation in 4.454 seconds, with the delivered order confirmed in Neon and both migrations applied.

No paid API or external routing service is required. Free web instances can sleep after 15 minutes without inbound traffic, have usage limits and do not provide a production SLA. On restart, the database outbox reconciler repairs missing dispatch jobs; riders must ping again after volatile Redis data loss. If an evaluator needs continuous availability, use a permitted hosting plan or schedule evaluation during active testing. The provided architecture is deploy-ready, but a specific hosted instance still needs database/Redis accounts and configuration.

## Trade-offs

One API deployment and an asynchronous worker keeps the operational footprint small. Scale HTTP and workers independently later; avoid sharing a Redis instance with unrelated applications and monitor queue lag, offer expiry and failed jobs. Capacity supports up to two concurrent orders per evaluator rider; full route optimization and surge pricing are not implemented. Redis-backed rate limiting protects auth, location and support endpoints.

## Evaluation deployment and access

See [submission verification — 27 December](docs/submission-verification.md) for the latest observed public API, route coverage, CI and read-only database checks.

See [evaluation readiness and troubleshooting](docs/evaluation-readiness.md) for a non-mutating readiness check, cold-start guidance and common failure diagnostics.

- Live API: https://tomato-dispatch-gu65.onrender.com
- Swagger UI: https://tomato-dispatch-gu65.onrender.com/docs
- Health: https://tomato-dispatch-gu65.onrender.com/health
- OpenAPI: https://tomato-dispatch-gu65.onrender.com/openapi.json

### Test logins

The evaluator endpoint provisions fresh customer, restaurant and rider identities on demand. Use the returned tokens as Bearer credentials; there is no shared password or token committed to this public repository.

For a password-based login, register a new test user with a unique email and a test password of 12–128 characters via `POST /api/auth/register`. Example body (replace email and password):

```json
{"email":"your-unique-test@example.com","password":"your-test-password-12-plus","role":"customer","location":{"lat":28.61,"lng":77.21}}
```

Then send that email/password to `POST /api/auth/login`. Roles customer, restaurant and rider are available through normal registration; evaluator fixtures generate all three role tokens. Admin creation is a separate protected database bootstrap command as documented above.

### Feature status and verification

| Feature | Status |
| --- | --- |
| M1 JWT roles, validation and error format | Implemented |
| M2 lifecycle and idempotent checkout | Implemented; live smoke test passed |
| M3 rider heartbeat/GEO and offline detection | Implemented; live location ping passed |
| M4 asynchronous offer dispatch, expiry, concurrent capacity safety | Implemented; local race tests passed; live single offer discovered in 2.93 seconds |
| M5 SSE and approximate ETA | Implemented; live snapshot passed |
| M6 signed payment and replay rejection | Implemented; live signature/replay checks passed |
| M7 support/tool routing and delay classification | Implemented; local routing mode verified live; optional Gemini selection not verified live |
| G1/G2 integration tests and load simulator | 10/10 local tests passed after Neon configuration support; 100 riders and 300 deliveries in 17.158 seconds locally |
| Bonus | Redis rate limiting implemented; optimized route batching and surge assignment not implemented |

The public deployment passed a synthetic checkout → payment → READY → rider offer acceptance → pickup → SSE/support → delivery flow. The 300-order benchmark is local, not a hosted capacity guarantee. The initial free Render database expires before 31 January if deployed on 25 December. The live API now uses Neon PostgreSQL instead of the expiring Render database; the database switch, migrations, API health, and a one-order delivery were verified on 25 December 2026. Render and Neon free-tier cold starts and quotas remain.

## AI usage log

ChatGPT was used substantially as a coding assistant for this project. The user supplied the assignment brief, budget constraint and repository, created the repository, connected GitHub, configured the deployment and supplied its public URL. ChatGPT proposed the stack and architecture, generated the code and migrations, implemented and debugged the API, dispatch worker, tracking and support modules, authored the tests/simulator and documentation, ran local tests and a synthetic load test, checked dependency security, committed the implementation to GitHub and ran a live smoke test against the deployed API. ChatGPT also prepared the Neon database integration and its configuration tests, verified the hosted database switch, updated the blueprint and documented the evaluation readiness checklist, dispatch correctness walkthrough, API permissions reference and final submission verification report. The user reviewed progress and performed the hosting setup.

AI-generated decisions and code should be reviewed against the actual repository; the documented test results are from executed tests, not estimates. The runtime support feature uses deterministic grounded responses with optional Gemini function selection; the deployed demo was verified using local routing and no external model key.

See [ARCHITECTURE.md](ARCHITECTURE.md) for diagrams, data model, transaction invariants and trade-offs.
