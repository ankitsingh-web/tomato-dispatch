# Submission verification — 27 December 2026

This report records checks performed against the public repository and hosted API on 27 December. It is a verification snapshot, not an availability guarantee for future requests.

## Observed results

| Check | Observed result |
| --- | --- |
| Repository visibility | Public |
| Backend CI for prior commit 48ba18a | Completed successfully |
| HTTPS GET /health | HTTP 200, status ok, on the first attempt |
| Root URL and Swagger redirect | HTTP 200 after following the redirect |
| OpenAPI document | HTTP 200 |
| Required route coverage | All ten required API paths/methods found in the live OpenAPI document |
| Neon database migrations | Two applied migration records |
| Neon delivered orders | One existing delivered test order |
| Rider capacity violations | Zero rows matching negative load or active + reserved load exceeding capacity |

The Neon checks were read-only. No new orders were created during this verification, and no application source, database configuration or deployed service was changed.

## OpenAPI coverage

- POST /api/orders
- POST /api/orders/{id}/status
- POST /api/riders/{id}/location
- POST /api/riders/{id}/offers/{offerId}/accept
- GET /api/orders/{id}
- GET /api/orders/{id}/track
- POST /api/eval/actors
- GET /api/riders/{id}/offers
- POST /api/payments/webhook
- POST /api/support/ask

The coverage check confirms the routes and HTTP methods are published in the live API specification; it is not a fresh functional execution of each route.

## Earlier test evidence and limitations

The README records the executed local test suite (10 passing tests), synthetic local dispatch benchmark (100 riders, 300 orders) and hosted order delivery flow. The default hosted support implementation uses grounded local tool routing; external Gemini selection is optional and was not verified live. Optimized route batching and surge pricing are not implemented. Render and Neon free-tier limits and idle startup delays remain; future uptime is not guaranteed.

For reproducible checks, see [evaluation readiness](evaluation-readiness.md), [dispatch correctness](dispatch-correctness.md), and [API permissions](api-permissions.md).
