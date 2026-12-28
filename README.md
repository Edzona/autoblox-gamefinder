# BloxRadar

Culture-to-Roblox Predictive Opportunity Radar — monorepo scaffold (Wave 0).

## Layout

- `apps/web` — React 19 + Vite + Tailwind CSS v4 PWA dashboard
- `workers/ingest` — Node/TypeScript ESM ingestion CLI
- `supabase/migrations` — timestamped, idempotent SQL migrations

## Getting started

```sh
npm install
npm run dev:web     # start the web app
npm run build       # build the web app
npm run typecheck   # typecheck all workspaces
```
