---
name: frontend-pwa-check
description: Build or review BloxRadar UI in apps/web — clean responsive Tailwind, dark-mode-first data-dense tables, accessible empty/loading/error states, no mock data shipped as live data, and passing tsc --noEmit + vite build with a valid PWA output.
argument-hint: "[component or page]"
allowed-tools:
  - read
  - grep
  - glob
  - edit
---

# Frontend PWA Check

Use this skill whenever you create or change anything under `apps/web/` (components, pages, styles, Vite/PWA config) and before declaring any frontend work done.

## Procedure

1. **Read before writing:** `apps/web/vite.config.ts`, `src/App.tsx`, `src/vite-env.d.ts`, `src/index.css`, and neighboring components. Reuse existing components, hooks, and Tailwind patterns.
2. **Model every data view as an explicit async state** (see *Specifications → Data states*) and render all four states.
3. **Build mobile-first:** design at 360 px width first, then add `sm:`/`md:`/`lg:` enhancements.
4. **Run the static checks** in *Specifications → Verification* and fix every failure.
5. **Run the mock-data and secret sweeps** and fix every hit.
6. **Report** the exact commands run and their results (pass/fail, bundle size of the main chunk, presence of `sw.js` and `manifest.webmanifest`).

## Specifications

### Visual & layout

- Dark mode is the default: `<html class="dark">`, base surface `bg-slate-950`/`#0b0f17`, text `text-slate-100`; light mode is optional, never required.
- Tailwind utilities only (Tailwind v4 via `@tailwindcss/vite`); no inline `style` except for truly dynamic values (e.g. a computed bar width). No additional CSS frameworks.
- Data-dense tables: `text-sm`, `tabular-nums` on numeric columns, right-aligned numbers, sticky header (`sticky top-0`), zebra or divider rows, and an `overflow-x-auto` wrapper so tables scroll horizontally on small screens instead of breaking layout.
- Numbers are formatted with `Intl.NumberFormat` (compact notation for visits, fixed decimals for scores); never render raw floats like `26.666666666666668`.
- Touch targets ≥ 44×44 px; layout must not overflow horizontally at 360 px width.

### Data states (required for every async view)

```ts
type AsyncState<T> =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'empty' }
  | { status: 'ready'; data: T };
```

- Loading: skeleton or spinner inside a container with `aria-busy="true"`; respect `prefers-reduced-motion` (`motion-safe:animate-*`).
- Error: `role="alert"`, a human-readable message, and a retry action when retrying is possible.
- Empty: `role="status"` with an explanation of *why* there is no data (e.g. "No ingestion run yet").
- Ready: tables include a `<caption>` (may be `sr-only`), `<th scope="col">`, and sortable headers expose `aria-sort`.

### Accessibility

- Semantic landmarks (`header`, `main`, `nav`), one `h1` per page, logical heading order.
- Visible focus styles (`focus-visible:ring-2`), full keyboard operability, no color-only meaning (pair color with text/icon for risk levels).
- Text contrast meets WCAG 2.1 AA (≥ 4.5:1 for body text) on the dark background.

### Mock data policy

- Sample/fixture data may live only in `apps/web/src/fixtures/` and may be loaded only when `import.meta.env.DEV` is true **and** the UI shows a visible "SAMPLE DATA" badge.
- Production code paths read only from Supabase (anon key, RLS-protected). If Supabase is unreachable or env vars are missing, render the error/empty state — never fall back to fixtures.
- Sweep: `grep -rn "fixtures" apps/web/src` must show imports only behind an `import.meta.env.DEV` guard; after build, `grep -rli "SAMPLE DATA" apps/web/dist` should return nothing.

### Secrets & env

- Only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` may be read in `apps/web`; they must be declared in `src/vite-env.d.ts`.
- `grep -ri "service_role\|SERVICE_ROLE_KEY\|GEMINI_API_KEY\|SERPAPI" apps/web --exclude-dir=node_modules --exclude-dir=dist` returns nothing; the same grep over `apps/web/dist` returns nothing.

### PWA

- `vite-plugin-pwa` with `registerType: 'autoUpdate'`; manifest has `name`, `short_name`, `start_url`, `display: 'standalone'`, `theme_color`, `background_color`, and icons.
- Data API responses (Supabase REST) must not be served stale from the service worker as if live: if runtime caching is added, use `NetworkFirst` with a short timeout and surface a "showing cached data from <time>" banner when serving from cache.

### Verification (all must pass)

- `npm run typecheck -w apps/web` (runs `tsc --noEmit` against app sources).
- `npm run build -w apps/web` (runs type-check + `vite build`).
- `apps/web/dist/sw.js` and `apps/web/dist/manifest.webmanifest` exist after build.

## Advice

- Keep data fetching in small hooks (`useOpportunities`, etc.) returning `AsyncState<T>`; components stay presentational.
- Show score inputs next to scores (see `culture-gap-scoring`) and a "last updated" timestamp from the data itself, not from the client clock.
- Prefer native elements (`<table>`, `<button>`, `<details>`) over div-based widgets; add a headless library only with user approval.
- Use `npm run preview -w apps/web` to sanity-check the production build and service worker locally.

## Forbidden Actions

- Shipping mock, sample, randomized, or hardcoded metrics in a production code path, or labeling fixture data as live.
- Using `any`/`@ts-ignore`/`@ts-expect-error` to silence type errors without a written justification in the summary.
- Importing or referencing server-only secrets (service-role key, Gemini, SerpAPI) in `apps/web`.
- Declaring frontend work complete without running the Verification commands.
- Adding UI/CSS frameworks or component libraries without user approval.

## Required from User

- Brand assets (final app icon/logo, colors) when replacing the placeholder SVG icon.
- Supabase anon URL/key in a local `.env` for live-data testing (never pasted into chat).
- Approval for any new UI dependency or for enabling a light theme.
