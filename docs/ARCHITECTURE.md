# BloxRadar — Architecture & Data-Flow Contract

BloxRadar is a Culture-to-Roblox Predictive Opportunity Radar. It pairs public Roblox game metrics with off-platform meme/media velocity (Know Your Meme, Google Trends) to surface untapped game concepts and IP takedown risk before they saturate Roblox's Explore charts.

Status: **Wave 0** — scaffold, configs, and agent skills only. No scrapers, no dashboards.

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
- `https://games.roblox.com/v1/games?universeIds={ids}`
- `https://apis.roblox.com/game-passes/v1/universes/{universeId}/game-passes?passView=Full&pageSize=100`
- `https://apis.roblox.com/game-passes/v1/game-passes/{gamePassId}/product-info`

Legacy `games.roblox.com/v1/games/{universeId}/game-passes` and `/details` endpoints, and any user/profile/presence/player-activity endpoints, are forbidden.

## Planned data model (Wave 1+, subject to `/supabase-schema-guard`)

| Table | Key | Purpose |
|---|---|---|
| `games` | `universe_id bigint` | Roblox universe metadata, `name_norm` (trgm GIN) |
| `game_snapshots` | `(universe_id, captured_at)` | Visits, playing, favorites, votes time series (`raw jsonb`) |
| `game_passes` | `game_pass_id bigint` → `games` | Monetization signals |
| `keywords` | `id`, unique `term_norm` (trgm GIN) | Meme/trend terms |
| `keyword_signals` | `(keyword_id, source, captured_at)` | Trends / KYM velocity inputs |
| `opportunity_scores` | `(keyword_id, computed_at, score_version)` | `V_ext`, `S_rbx`, Gap, inputs |

All Roblox IDs are `bigint`; all `public` tables have RLS enabled with select-only client policies.

## Scoring contracts (summary — source of truth is `/culture-gap-scoring`)

- **Micro-Breakout Velocity** — relative daily visit growth, floored at 1,000 prior visits.
- **Visit Efficiency** — Bayesian approval × favorites per 1k visits; `null` at 0 visits.
- **Clone Saturation** `S_rbx = keyword_clones_14d` — distinct universes created in the last 14 days matching the keyword (trgm similarity ≥ 0.40 or token subset).
- **Untapped Meme Gap Score** — `Gap = V_ext * (1 / (1 + log10(1 + S_rbx)))`.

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
