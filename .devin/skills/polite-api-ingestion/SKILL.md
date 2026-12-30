---
name: polite-api-ingestion
description: Build or review BloxRadar ingestion jobs in workers/ingest — batched Roblox universeId requests, exponential backoff with jitter on 429/5xx, request timeouts, structured JSON logging, strict --dry-run, and only the approved public Roblox endpoints.
argument-hint: "[job name]"
allowed-tools:
  - read
  - grep
  - glob
  - edit
---

# Polite API Ingestion

Use this skill whenever you write or change code in `workers/ingest/` that performs HTTP requests (Roblox, Know Your Meme, Google Trends/SerpAPI, Gemini) or writes to Supabase.

## Procedure

1. **Read the existing worker first:** `workers/ingest/src/index.ts`, `src/lib/args.ts`, `src/lib/logger.ts`, and any existing HTTP client. Reuse the shared HTTP client and logger — never call `fetch` directly from a job.
2. **Confirm the endpoint is on the allow-list** in *Specifications*. If a needed endpoint is not listed, stop and ask the user before using it.
3. **Implement the job as pure stages:** `fetch` (HTTP, polite client) → `transform` (pure, unit-tested, no I/O) → `persist` (Supabase upsert). `persist` is skipped entirely under `--dry-run`.
4. **Batch IDs** before calling multi-ID endpoints (see batching rules) and paginate cursor endpoints until the cursor is empty or a `--limit` is reached.
5. **Wrap every request** with timeout + retry/backoff + structured logs via the shared client.
6. **Write unit tests** (vitest) for: chunking, backoff delay calculation (with an injected RNG), retry classification (which statuses retry), `Retry-After` parsing, and dry-run guaranteeing zero writes (inject a fake persister and assert it was never called).
7. **Verify:** `npx tsc --noEmit -p workers/ingest`, `npm test -w workers/ingest`, then run the job once with `--dry-run` and a small `--limit` and inspect the JSON log lines.

## Specifications

### Approved Roblox endpoints (public, unauthenticated, GET only)

| Purpose | Endpoint |
|---|---|
| placeId → universeId | `https://apis.roblox.com/universes/v1/places/{placeId}/universe` |
| Game metadata & metrics (batched) | `https://games.roblox.com/v1/games?universeIds={ids}` (comma-separated; max 50 IDs verified — 100 IDs → HTTP 400 code 9) |
| Game up/down votes (batched) | `https://games.roblox.com/v1/games/votes?universeIds={ids}` (approved by user 2026-12-28; same 50-ID batching) |
| Game passes for a universe | `https://apis.roblox.com/game-passes/v1/universes/{universeId}/game-passes?passView=Full&pageSize=100` (paginate via `pageToken` / `nextPageToken`) |
| Single game pass product info | `https://apis.roblox.com/game-passes/v1/game-passes/{gamePassId}/product-info` |
| Omni-search keyword discovery | `https://apis.roblox.com/search-api/omni-search?searchQuery={q}&sessionId={uuid}&pageType=all` (approved by user 2026-12-28; paginate via `pageToken`, one `sessionId` per run) |

- Response field names and the pagination cursor field for the game-passes list must be verified against a live response (logged under `--dry-run`) before writing the transform; do not guess field names. Validate every response with a runtime schema check (e.g. a hand-written type guard or zod if adopted) and log + skip malformed items rather than crashing the batch.
- Call `product-info` only when the `passView=Full` list lacks the data needed (e.g. price), and cache results per run.

### Explicitly forbidden Roblox endpoints

- `https://games.roblox.com/v1/games/{universeId}/game-passes` (legacy, deprecated).
- `https://games.roblox.com/v1/games/{universeId}/details` and any other legacy `/details` endpoint.
- Any endpoint that returns user profiles, presence, friends, followers, inventories, badges-per-user, or player activity (`users.roblox.com`, `presence.roblox.com`, `friends.roblox.com`, `inventory.roblox.com`, etc.).
- Any authenticated endpoint, `.ROBLOSECURITY` cookies, or Open Cloud API keys.

### Batching

- `universeIds` are deduplicated, then chunked into batches of **50 by default**; configurable via `INGEST_BATCH_SIZE`, hard-clamped to the range **[50, 100]** (if the API rejects 100, fall back to 50 and log a warn).
- Pure helper `chunk<T>(items: T[], size: number): T[][]` with tests for empty input, exact multiples, and a remainder chunk.

### Request politeness

- Global concurrency ≤ 2 in-flight requests per host; minimum 250 ms between request starts per host (KYM: ≥ 2000 ms).
- Every request has a timeout: `AbortSignal.timeout(10_000)` (configurable via `INGEST_TIMEOUT_MS`).
- Send a descriptive `User-Agent`: `BloxRadar-Ingest/<version> (+<repo or contact URL>)`.
- Know Your Meme: check and honor `robots.txt` before fetching, cache pages per run, never crawl beyond the specific pages the job needs.
- Google Trends: use SerpAPI (`engine=google_trends`) only when `SERPAPI_KEY` is set; otherwise skip the source with a `warn` log — never scrape Google directly.

### Approved non-Roblox endpoints (approved by user 2026-12-30)

| Purpose | Endpoint | Rules |
|---|---|---|
| KYM robots policy | `https://knowyourmeme.com/robots.txt` | fetch + honor before any KYM page |
| KYM confirmed-meme feed | `https://knowyourmeme.com/memes.rss` | ≥ 2000 ms between requests to the host; robots.txt honored; no trending feed exists |
| Google Trends rising queries | `https://serpapi.com/search.json?engine=google_trends&data_type=RELATED_QUERIES` | `api_key` stays in the query string but is never logged (log the path only / redact `api_key`) |
| Gemini IP-risk classification | `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` | key in `x-goog-api-key` header, never in the URL or logs |

### Retry & backoff

- Retry on: HTTP `429`, `500–599`, network errors, and timeouts. Do **not** retry other `4xx` (log as `warn` and skip the item/batch).
- Max 5 retries. Delay for attempt `n` (0-based): `full_jitter = random(0, min(cap, base * 2^n))` with `base = 1000 ms`, `cap = 60_000 ms`.
- If the response carries `Retry-After` (seconds or HTTP-date), wait `max(retryAfter, computed_delay)`.
- Inject the RNG and sleep function so backoff is deterministic in tests.

### Structured logging

- One JSON object per line via `src/lib/logger.ts`. Required fields: `ts` (ISO-8601), `level`, `msg`, `run_id`, `job`, `dry_run`.
- HTTP events add: `host`, `path` (no query secrets), `status`, `attempt`, `duration_ms`, `batch_size`.
- End of run: one `info` summary line with counts (`requests`, `retries`, `items_fetched`, `items_written` or `items_would_write`, `errors`).
- Never log API keys, auth headers, full SerpAPI URLs containing `api_key`, or service-role keys.

### `--dry-run` contract (strict)

- Zero database writes: the Supabase client is never constructed in dry-run (use a no-op persister), so a write is impossible rather than merely skipped.
- Zero paid/quota calls: no Gemini and no SerpAPI requests in dry-run; log what would have been called.
- Public Roblox/KYM GETs are allowed so payload shapes can be inspected; combine with `--limit` to keep runs small.
- Exit code 0 on success, non-zero on fatal errors in both modes.

## Advice

- Keep `transform` functions pure so they can be tested with recorded fixtures under `workers/ingest/test/fixtures/` (fixtures are test-only data, never persisted).
- Prefer upserts keyed on natural keys (`universe_id`, `(universe_id, captured_at)`) so re-runs are idempotent.
- A partially failed batch should not abort the whole run; record the failure and continue, then exit non-zero if the error count exceeds a threshold.
- When GitHub Actions runs the cron, secrets come from repository secrets; never echo them in workflow steps.

## Forbidden Actions

- Calling any endpoint not on the approved list, especially the legacy `games.roblox.com/v1/games/{universeId}/game-passes` and `/details` endpoints.
- Scraping or storing user profiles, usernames of players, presence, friends, or player activity of any kind.
- Using authenticated Roblox sessions, cookies, or bypassing rate limits (proxy rotation, header spoofing, CAPTCHA solving).
- Unbounded loops/pagination without a `--limit` or cursor termination check.
- Writing to Supabase, calling Gemini, or calling SerpAPI when `--dry-run` is set.
- Logging secrets or committing real API responses that contain personal data.

## Required from User

- A contact URL/email for the `User-Agent` string.
- Confirmation of acceptable run cadence (cron schedule) and daily request budget.
- `SERPAPI_KEY` (optional) and `GEMINI_API_KEY` provisioned as GitHub Actions secrets / local `.env` — never pasted into chat.
- Approval before adding any new external data source or endpoint.
