# Evaluation readiness and troubleshooting

This checklist is for the hosted evaluation deployment or a locally running API. It does not change the application, schema, or deployment settings.

## Before starting the evaluation

1. Open [API documentation](https://tomato-dispatch-gu65.onrender.com/docs/) and confirm the [OpenAPI specification](https://tomato-dispatch-gu65.onrender.com/openapi.json) is accessible without signing in.
2. Wait until the health endpoint returns `{"status":"ok"}`. The free Render instance may need approximately a minute to wake up after inactivity. A transient 502, 503 or timeout during this period does not prove that the order API itself is broken.
3. Verify the evaluator's actor endpoint is enabled and use fresh synthetic actors for the test. The existing deployment has the evaluation payment secret configured server-side. Do not share database URLs, JWT secrets or provider credentials in logs or screenshots.
4. Start sending rider location updates every five seconds before moving paid orders to READY. Rider availability expires after 60 seconds without a ping.
5. Begin performance timing once the service is ready, if permitted by the evaluation procedure. Do not include an unreported warm-up or change the evaluator's scoring rules.

## Non-mutating readiness check

From a shell with curl installed:

```bash
BASE=https://tomato-dispatch-gu65.onrender.com
curl --fail --silent --show-error --retry 6 --retry-delay 5 \
  --retry-max-time 120 --max-time 30 "$BASE/health"
curl --fail --silent --show-error "$BASE/openapi.json" -o openapi.json
```

Expected health response: `{"status":"ok"}`. The health endpoint is a liveness check, not a complete proof that payment, Redis, and database operations work. For an end-to-end test, use the simulator documented in the README. A small smoke test creates real synthetic records in the target database; use a disposable environment for repeated or high-volume runs.

## Diagnose common failures

| Symptom | What to check |
| --- | --- |
| First request times out or returns 502 | Allow time for the service to wake up; retry the non-mutating health request. Check Render deployment and runtime logs if the failure persists. |
| Health is up but operations return database errors | Verify the Neon compute is available, its quota is not exhausted, and both connection URLs are configured. Check recent migration and database connection logs. |
| No rider offer arrives | Confirm successful payment, READY status, fresh rider heartbeat, dispatch radius, remaining rider capacity, and the worker/outbox logs. |
| Offer acceptance returns 409 | Fetch current offers; the offer might have expired or already been resolved. Do not reuse an expired offer. |
| Tracking disconnects | Wake the service if needed and reconnect the authorized SSE stream. Check that the rider continues sending fresh coordinates. |
| Payment is rejected | Check the raw JSON bytes, timestamp, signing secret, event ID and order total. Retry only according to the webhook/idempotency contract. |

## Free-tier availability

Render free web services can enter idle sleep. Neon has separate compute, storage, and network quotas; Redis state is volatile on its free instance. Check provider usage dashboards before evaluation, avoid continuous load tests on the hosted demo, and do not assume production-grade availability or throughput. See [Render free hosting limits](https://render.com/docs/free) and [Neon plans](https://neon.com/docs/introduction/plans).

No keep-alive scheduler is required for this checklist. If a known evaluation window is available, verify readiness before that window starts. Do not modify or retry the evaluator's tests on its behalf.

## Existing validation evidence

- All 10 local backend tests passed after the Neon connection configuration changes.
- The local simulator delivered 300 orders with 100 riders in 17.158 seconds, without a detected double assignment or capacity violation.
- The hosted Neon smoke test delivered one synthetic order in 4.454 seconds and the final DELIVERED state was checked in Neon.

These are earlier observed test results, not a new benchmark or hosted capacity guarantee. See the repository README for the complete test and feature status.
