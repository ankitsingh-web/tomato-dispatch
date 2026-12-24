# Tomato Dispatch — Architecture

## System context

The API and asynchronous dispatch worker run in one deployable Node.js process. PostgreSQL holds durable business state; Redis handles coordinates, heartbeat expiry, BullMQ queues, pub/sub and rate limiting. The worker does not execute dispatch inside the READY HTTP handler.

```mermaid
flowchart LR
  U[Customer, restaurant, rider] --> A[Express API / JWT / Zod]
  P[Mock payment provider] -->|Signed raw webhook| A
  A -->|Order state + outbox transaction| DB[(PostgreSQL)]
  A -->|Location pings| R[(Redis GEO and heartbeats)]
  DB --> O[Outbox publisher]
  O --> Q[BullMQ]
  Q --> W[Dispatch and expiry worker]
  W -->|Nearest online candidates| R
  W -->|Order and rider row locks| DB
  A -->|Authorized snapshots| T[SSE tracking]
  R -->|Pub/Sub updates| T
  T --> U
  A --> S[Support / get_order_context]
  S --> DB
  S --> R
  S -. Optional function selection .-> L[Gemini]
```

## Data model (PostgreSQL)

```mermaid
erDiagram
  ACTORS ||--o| RIDERS : "rider profile"
  ACTORS ||--o{ ORDERS : "customer_id"
  ACTORS ||--o{ ORDERS : "restaurant_id"
  RIDERS o|--o{ ORDERS : "rider_id"
  ORDERS ||--o{ RIDER_OFFERS : has
  RIDERS ||--o{ RIDER_OFFERS : receives
  ORDERS ||--o{ PAYMENT_EVENTS : paid_by
  ACTORS {
    uuid id PK
    text role
    text email UK
    text password_hash
    float lat
    float lng
  }
  RIDERS {
    uuid id PK,FK
    int capacity
    int active_load
    int reserved_load
  }
  ORDERS {
    uuid id PK
    uuid customer_id FK
    uuid restaurant_id FK
    uuid rider_id FK
    text status
    text payment_status
    numeric total
    jsonb items
    text idempotency_key
    text request_hash
    timestamp ready_at
    timestamp assigned_at
  }
  RIDER_OFFERS {
    uuid id PK
    uuid order_id FK
    uuid rider_id FK
    text status
    timestamp expires_at
  }
  PAYMENT_EVENTS {
    text id PK
    uuid order_id FK
    numeric amount
  }
  OUTBOX {
    uuid id PK
    text kind
    uuid entity_id
    timestamp run_at
    timestamp published_at
  }
```

The outbox's entity ID refers to an order for dispatch jobs or an offer for expiry jobs. It is not a polymorphic foreign key. Migrations are in `migrations/`.

| Invariant | Database mechanism |
|---|---|
| One checkout for each customer/idempotency key | Unique compound constraint and normalized request hash |
| One pending / one accepted offer per order | Partial unique indexes |
| No rider overload | Nonnegative active/reserved load and combined capacity check |
| No duplicate payment event | Payment event ID primary key |
| Durable dispatch intent | READY transition and outbox insertion in the same transaction |

## Dispatch sequence

1. Restaurant marks a paid order READY; PostgreSQL commits the state and outbox event together.
2. Publisher queues due outbox jobs using stable IDs. Job retries are safe; reconciliation repairs stranded work.
3. Worker looks up nearby online riders in Redis, sorted by distance. A fresh heartbeat is required.
4. With the order row locked, the worker reserves a slot through a conditional rider-row update and creates one pending offer. An expiry job is scheduled for 30 seconds later.
5. Acceptance locks the order, checks offer ownership, status and the database clock, then atomically transfers one reserved slot to active load and assigns the rider. Repeated acceptance of the same accepted offer returns the existing assignment. A competing or expired offer cannot assign the order.
6. An expiry job releases the pending reservation and schedules another dispatch attempt. Delivery or allowed cancellation releases capacity.

The transaction holds locks in order-then-rider order. Redis is a candidate/location store, not the final authority on assignment. If Redis restarts, the outbox reconciler can repair work; rider pings must refresh locations.

## Lifecycle, payments and tracking

- Lifecycle: PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED (with role-specific cancellation before pickup). Payment status is separate; acceptance requires PAID.
- Raw webhook bytes are signed with the configured HMAC-SHA256 secret. A bounded timestamp window, timing-safe signature comparison, unique event ID and matching total prevent forged/replayed state changes.
- Each location ingestion uses Redis rather than a PostgreSQL write. An expiring latest-location value and heartbeat sorted set support the 60-second offline rule.
- Authorized SSE subscriptions receive an immediate snapshot, pub/sub updates and periodic refresh. ETA uses haversine distance, a road-distance factor, assumed urban speed and a pickup buffer; it is an estimate, not a navigation service.
- The support route authorizes the actor and calls `get_order_context` for real order data. The no-key mode selects the tool locally; optional Gemini function selection does not author order state or ETA. The deterministic renderer produces the answer and operations delay classification.

## Trade-offs and limits

- PostgreSQL constraints/locks provide correctness under concurrency at the cost of database contention. Explicit, parameterized SQL was selected over an ORM for clarity of the transaction boundaries.
- A modular monolith minimizes operational overhead; the queue and worker can be separated into independently scaled processes in a production deployment. The local 100-rider/300-order simulator completed in 17.158 seconds; this is not a hosted throughput guarantee.
- Redis stores the latest coordinates only. Full location history, road routing, production traffic-aware ETA, optimized multi-order routes and surge pricing are future work. Capacity-based concurrent assignments and Redis rate limiting are implemented.
- Free hosting has cold starts, quotas and no production SLA. The deployment uses Neon PostgreSQL (pooled application connections, direct migration connection) rather than the initial expiring Render database. Confirm free-tier quotas and evaluator availability for the submission period. Redis volatility is tolerated through durable order/outbox state, but location heartbeats must be re-sent.
- The payment provider is simulated; real production systems would have server-owned menu pricing, refund handling and provider-specific reconciliation. The evaluator actor hook is intended only for the isolated evaluation deployment.
