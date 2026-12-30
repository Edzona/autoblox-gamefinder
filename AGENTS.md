# AGENTS.md

npm workspaces monorepo (Node 24). Contracts live in `docs/ARCHITECTURE.md` and `.devin/skills/`.

## Verification commands
- `npm install`
- `npm run typecheck` — `tsc -b --noEmit` (apps/web) + `tsc --noEmit` (workers/ingest)
- `npm run build` — apps/web `tsc -b && vite build`; expect `apps/web/dist/sw.js` and `manifest.webmanifest`
- `npm test -w workers/ingest` — vitest
- `npm run dev -w workers/ingest -- --dry-run` — worker smoke test (JSON log lines)
- `npm run ingest -w workers/ingest -- --job=poll --dry-run --fixture=test/fixtures/poll.json` — offline fixture replay of the poll job (batched request logs + `items_would_write` summary)
- `npm run ingest -w workers/ingest -- --job=trends --dry-run` — live KYM memes.rss fetch (fixture fallback), zero SerpAPI/Gemini calls, `trend normalized` log lines
- `npm i --no-save @electric-sql/pglite && npx tsx workers/ingest/test/sqlcheck/check_gap_radar.ts` — gap-radar migration verification (then `npm prune`; manifests must stay unchanged)

## Skills to apply
- DB/migrations: `/supabase-schema-guard`
- Any HTTP/ingestion code: `/polite-api-ingestion`
- Any score/metric: `/culture-gap-scoring`
- Any apps/web change: `/frontend-pwa-check`
