# Skills Registry

Inventory of agent skills available to this project. Local skills live in `.devin/skills/<name>/SKILL.md` and are invoked as slash commands.

## Local project skills (authored for BloxRadar)

| Skill | Path | Scope |
|---|---|---|
| `/supabase-schema-guard` | `.devin/skills/supabase-schema-guard/SKILL.md` | Idempotent migrations, strict FKs, `pg_trgm` GIN indexes, RLS everywhere, no service-role key in `apps/web` |
| `/polite-api-ingestion` | `.devin/skills/polite-api-ingestion/SKILL.md` | Batched universeIds (50–100), backoff + jitter on 429/5xx, timeouts, JSON logs, strict `--dry-run`, approved Roblox endpoints only |
| `/culture-gap-scoring` | `.devin/skills/culture-gap-scoring/SKILL.md` | MBV, Visit Efficiency, Clone Saturation (`keyword_clones_14d`), Gap Score `V_ext * (1 / (1 + log10(1 + S_rbx)))` + required edge-case tests |
| `/frontend-pwa-check` | `.devin/skills/frontend-pwa-check/SKILL.md` | Dark-mode-first responsive Tailwind, accessible states, no mock data as live, `tsc --noEmit` + `vite build` |

## Existing third-party skills found (source check, 2026-12-28)

| Location | Result |
|---|---|
| `<repo>/.agents/skills/` | Not present |
| `<repo>/.claude/skills/` | Not present |
| `<repo>/.cursor/skills/` | Not present |
| `~/.agents/skills/`, `~/.claude/skills/`, `~/.cursor/skills/` | Not present |
| `~/.config/devin/skills/`, `~/.codeium/windsurf/skills/` | Not present |
| Devin plugin marketplace | `notion` plugin (CognitionAI/devin-marketplace) — 14 Notion workflow skills (`notion:search`, `notion:create-page`, `notion:tasks-*`, …). Not related to this codebase; no action needed. |
| Devin built-ins | `devin-cli`, `declarative-repo-setup`, `upload-secrets` |

No Supabase, TypeScript/React, or Playwright/PWA community skills are installed.

## Recommended external skills — audit manually before importing

Nothing below has been downloaded or installed. Read each `SKILL.md` and **every bundled script** before importing, pin to a specific commit SHA, and copy into `.devin/skills/` only after review. Check that they don't conflict with the local skills (local skills take precedence for BloxRadar-specific contracts).

| Skill | Source | Why it may help | Audit notes |
|---|---|---|---|
| `supabase-postgres-best-practices` | `github.com/supabase/agent-skills` (MIT, maintained by Supabase) | Index, RLS, and query-performance rules complementing `/supabase-schema-guard` | Instructions plus a `references/` folder; check it doesn't conflict with our `extensions` schema convention |
| `supabase` | `github.com/supabase/agent-skills` (MIT) | supabase-js / CLI / RLS guidance for Wave 1 client wiring | Broad scope; may suggest products we don't use (Auth, Edge Functions) |
| `react-best-practices` | `github.com/vercel-labs/agent-skills` (MIT) | React performance rules (waterfalls, bundle size, re-renders) | Contains many Next.js/server rules not applicable to a Vite SPA; consider extracting only client-side rules |
| `webapp-testing` | `github.com/anthropics/skills` | Playwright-based local UI/PWA verification and screenshots | **Ships executable Python scripts** (`scripts/with_server.py`) and needs Python + Playwright; review scripts and license (`LICENSE.txt`) carefully |

Install-script shortcuts such as `npx skills add ...` fetch and write files from the network; prefer a manual, reviewed copy at a pinned commit instead.
