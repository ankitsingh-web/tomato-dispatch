# Tomato Dispatch

Scalable food delivery backend with concurrent rider dispatch, real-time tracking and AI-powered support.

## Development

Use Node.js 22.18+ (Node 24 recommended).

```bash
npm ci
docker compose up -d
cp .env.example .env
npm run dev
npm test
npm run typecheck
```

Replace the sample environment secrets before running a deployed instance. Never commit a real environment file.

`GET /health` returns the API liveness status. Other modules are being implemented in successive commits.
