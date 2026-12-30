# BloxRadar — Architecture & Data-Flow Contract

BloxRadar is a Culture-to-Roblox Predictive Opportunity Radar. It pairs public Roblox game metrics with off-platform meme/media velocity (Know Your Meme, Google Trends) to surface untapped game concepts and IP takedown risk before they saturate Roblox's Explore charts.

Status: **Wave 1** — Supabase schema + Roblox ingestion worker (discover/poll/passes/score jobs) + pure scoring functions + GitHub Actions ingest workflow. No dashboard changes yet.

## Components

| Path | Role | Runtime | Secrets it may hold |
|---|---|---|---|
| `apps/web` | React + Vite + TS + Tailwind PWA (read-only dashboard) | Browser | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` only |
| `workers/ingest` | Node/TS CLI ingestion + scoring worker | GitHub Actions cron / local | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `SERPAPI_KEY` (optional) |
| `supabase/migrations` | Timestamped, idempotent PostgreSQL migrations (`pg_trgm`) | Supabase Postgres | — |
| `.devin/skills` | Agent skills that enforce the contracts below | Devin | — |

## Data flow

```
 Roblox public APIs ─┐
 Know Your Meme ─────┼─► workers/ingest ──(service role, upsert)──► Supabase Postgres ──(anon key, RLS select)──► apps/web PWA
 Google Trends ──────┘     fetch → transform → score → persist         tables + views                         read-only UI
 (via SerpAPI)             (--dry-run: no persist, no paid calls)
                           Gemini: optional enrichment (e.g. IP-risk / keyword extraction)
```

1. **Discover** — seed keywords (memes/trends) and Roblox games (placeId → universeId).
2. **Fetch** — batched, polite HTTP (see `/polite-api-ingestion`).
3. **Transform** — pure functions normalize payloads and titles.
4. **Score** — pure, versioned functions (see `/culture-gap-scoring`).
5. **Persist** — idempotent upserts with the service role; skipped under `--dry-run`.
6. **Serve** — the PWA reads RLS-protected tables/views with the anon key.

## Allowed external endpoints (Roblox)

- `https://apis.roblox.com/universes/v1/places/{placeId}/universe`
- `https://games.roblox.com/v1/games?universeIds={ids}` (≤ 50 IDs per request — 100 IDs → HTTP 400 code 9)
- `https://games.roblox.com/v1/games/votes?universeIds={ids}` (approved 2026-12-28; same 50-ID batching)
- `https://apis.roblox.com/game-passes/v1/universes/{universeId}/game-passes?passView=Full&pageSize=100` (paginate via `pageToken`)
- `https://apis.roblox.com/game-passes/v1/game-passes/{gamePassId}/product-info`
- `https://apis.roblox.com/search-api/omni-search?searchQuery={q}&sessionId={uuid}&pageType=all` (approved 2026-12-28; paginate via `pageToken`)

Legacy `games.roblox.com/v1/games/{universeId}/game-passes` and `/details` endpoints, and any user/profile/presence/player-activity endpoints, are forbidden.

## Data model (Wave 1 — `supabase/migrations/20261228000100_initial_schema.sql`)

| Table | Key | Purpose |
|---|---|---|
| `games` | `universe_id bigint` | Universe metadata: `name_norm` + `name_tokens` (trgm/GIN), creator, genre, `roblox_created_at`, `discovered_via`, `discovery_keyword`, `passes_enriched_at`, first/last seen |
| `game_snapshots` | `(universe_id, captured_at)` | Visits, playing, favorites, votes time series; `raw jsonb`; `captured_at` bucketed by `SNAPSHOT_BUCKET_MINUTES` for idempotent upserts |
| `game_passes` | `game_pass_id bigint` → `games` | Monetization signals: `price`, `is_for_sale`, `raw jsonb` |
| `game_scores` | `(universe_id, score_version)` | Latest-per-version score read model written by `refresh_game_scores()`: ccu_now, ccu_growth_48h, MBV, VE, pass stats, keyword_clones_14d, opportunity_score |
| `media_trends` | `id` identity, unique `term_norm` | Meme/trend terms from seed/KYM/Google Trends/manual sources (trgm GIN on `term`, `term_norm`) |
| `trend_roblox_matches` | `(trend_id, universe_id)` | Trend↔game fuzzy matches (`trigram` or `token_subset`) |

`public.refresh_game_scores(p_as_of)` (security invoker, `search_path=''`, execute granted to `service_role` only) recomputes the `v1` score rows: latest snapshot per game, a 48–72h baseline for `ccu_growth_48h`/MBV, per-game `keyword_clones_14d` (game title as keyword, self excluded), pass stats, and `opportunity_score` — upserted on `(universe_id, score_version)`.

All Roblox IDs are `bigint`; all `public` tables have RLS enabled with select-only client policies (`<table>_public_read`); writes happen only via the service role.

## Ingest worker jobs (`npm run ingest -w workers/ingest -- --job=<name>`)

| Job | What it does |
|---|---|
| `discover` | placeId→universeId lookups + omni-search keywords → batched `/v1/games` metadata → upsert `games` |
| `poll` | tracked universe IDs (`--universe-ids` or `games` table) → `/v1/games` + `/v1/games/votes` → upsert `game_snapshots` (bucketed) + refresh `games` metadata |
| `passes` | micro-breakout candidates (latest `game_scores` filtered by `isMicroBreakout`, or `--universe-ids`) → paginated game-passes (+ product-info fallback) → upsert `game_passes`, set `passes_enriched_at` |
| `score` | calls `rpc refresh_game_scores` |

Flags: `--dry-run` (no writes, no paid calls), `--limit`, `--place-ids`, `--keywords`, `--universe-ids`, `--fixture=<path>` (offline JSON replay of path+query → response).

## Scoring contracts (summary — source of truth is `/culture-gap-scoring`)

- **Micro-Breakout Velocity** — relative daily visit growth, floored at 1,000 prior visits.
- **Visit Efficiency** — Bayesian approval × favorites per 1k visits; `null` at 0 visits.
- **Clone Saturation** `S_rbx = keyword_clones_14d` — distinct universes created in the last 14 days matching the keyword (trgm similarity ≥ 0.40 or token subset); per-game form uses the game's own title and excludes itself.
- **Untapped Meme Gap Score** — `Gap = V_ext * (1 / (1 + log10(1 + S_rbx)))`.
- **CCU Growth 48h** — `(curr − base)/max(base, 10)` over the latest 48–72h baseline.
- **Opportunity Score v1** — `100 * (0.4·growtĥ + 0.3·mbv̂ + 0.3·vê) * (1/(1+log10(1+clones)))` with caps `{3, 0.5, 50}`; see `/culture-gap-scoring` §9.

## Invariants

- The service-role key never appears in `apps/web` source or build output; no secret uses a `VITE_` prefix.
- Missing data is `null`, never a fabricated `0` or mock value; the UI shows explicit empty/error states.
- Migrations are append-only and idempotent.
- Every ingestion job supports `--dry-run` (zero writes, zero paid calls).

## Commands

- `npm install` — install all workspaces.
- `npm run dev:web` — run the PWA locally.
- `npm run build` — production build of `apps/web`.
- `npm run typecheck` — `tsc --noEmit` for `apps/web` and `workers/ingest`.
- `npm test -w workers/ingest` — worker unit tests (vitest).
- `npm run dev -w workers/ingest -- --dry-run` — run the worker without side effects.
- `npm run ingest -w workers/ingest -- --job=poll --dry-run --fixture=test/fixtures/poll.json` — offline fixture replay of the poll job.
