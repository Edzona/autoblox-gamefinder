---
name: supabase-schema-guard
description: Author or review Supabase/PostgreSQL migrations for BloxRadar — idempotent SQL, strict foreign keys, pg_trgm GIN indexes for fuzzy title matching, RLS on every public-read table, and zero service-role key exposure in apps/web.
argument-hint: "[migration file or table name]"
allowed-tools:
  - read
  - grep
  - glob
  - edit
---

# Supabase Schema Guard

Use this skill whenever you create, edit, or review anything under `supabase/migrations/`, add a table/view/function/policy, or touch Supabase credentials anywhere in the repo.

## Procedure

1. **Read context first.** List `supabase/migrations/` in filename order and read every existing migration that touches the objects you are changing. Read `docs/ARCHITECTURE.md` (data model section) so names and relationships stay consistent.
2. **Never edit an applied migration.** Create a new file named `YYYYMMDDHHMMSS_snake_case_description.sql` (UTC timestamp, strictly greater than the latest existing file). One logical change per file.
3. **Write idempotent SQL** using the patterns in *Specifications*. The file must be safe to run twice in a row against the same database with no error and no change on the second run.
4. **Model keys and relationships explicitly:** primary keys, `not null`, `references ... on delete <action>` on every FK, `check` constraints for domain rules, an index on every FK column.
5. **Add fuzzy-matching indexes** (`pg_trgm` GIN) on every column used for title/keyword similarity.
6. **Enable RLS** on every table in `public` and add explicit policies (anon/authenticated = read-only where the table is public-read; no write policies for client roles).
7. **Run the security sweep** (see *Specifications → Key exposure checks*) and fix any finding before finishing.
8. **Verify.** If the Supabase CLI and a local stack are available, run `supabase db reset` (local only) and then re-apply the new migration a second time to prove idempotency. Otherwise, state clearly that DB verification was not executed and list the exact commands the user should run.
9. **Update `docs/ARCHITECTURE.md`** data-model section if tables/columns/relationships changed.

## Specifications

### Idempotency patterns (required)

```sql
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

create table if not exists public.games (
  universe_id   bigint primary key,                 -- Roblox IDs exceed int32: always bigint
  root_place_id bigint not null,
  name          text   not null,
  name_norm     text   not null,                    -- normalized title (lowercase, NFKC, stripped tags)
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

alter table public.games add column if not exists creator_type text;

do $$ begin
  alter table public.games
    add constraint games_creator_type_chk check (creator_type in ('User','Group'));
exception when duplicate_object then null; end $$;

create index if not exists games_name_norm_trgm_idx
  on public.games using gin (name_norm extensions.gin_trgm_ops);

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;

drop trigger if exists games_touch_updated_at on public.games;
create trigger games_touch_updated_at before update on public.games
  for each row execute function public.touch_updated_at();

alter table public.games enable row level security;
drop policy if exists "games_public_read" on public.games;
create policy "games_public_read" on public.games
  for select to anon, authenticated using (true);
```

- Tables: `create table if not exists`. Columns: `add column if not exists`. Indexes: `create index if not exists`. Functions/views: `create or replace`. Constraints, enum types: wrap in `do $$ ... exception when duplicate_object then null; end $$;`. Policies and triggers: `drop ... if exists` then `create`.
- Data backfills must be guarded (`where ... is null`, `on conflict do nothing/update`) so re-runs are no-ops.

### Data-type and key rules

- All Roblox identifiers (`universe_id`, `place_id`, `game_pass_id`, `creator_id`) are `bigint`. Never `int`/`integer`, never `text`.
- Timestamps are `timestamptz`. Money/Robux prices are `integer` (Robux are whole units) with `check (price >= 0)`.
- Every FK declares `on delete cascade` (child snapshots of a parent) or `on delete restrict` (shared reference data) explicitly — never rely on the default.
- Every FK column has its own btree index.
- Time-series tables (e.g. `game_snapshots`) use a composite unique key such as `(universe_id, captured_at)` so ingestion upserts are idempotent.

### Fuzzy matching

- Store a normalized title column (`name_norm`) and a keyword table (`keywords.term_norm`); both get `gin (<col> extensions.gin_trgm_ops)` indexes.
- Similarity queries reference the schema-qualified operator class / functions (`extensions.similarity`, `extensions.gin_trgm_ops`) or set `search_path` explicitly inside functions.
- Default similarity threshold for clone matching is defined in the `culture-gap-scoring` skill (0.40); do not hardcode a different value in SQL without updating that skill.

### RLS & roles

- `alter table ... enable row level security` on **every** table in `public`, including internal ones (internal tables simply get no client policies).
- Client roles (`anon`, `authenticated`) get `select` policies only. All writes come from the ingest worker using the service role (which bypasses RLS).
- Functions marked `security definer` must `set search_path = ''` and be reviewed explicitly in the summary.

### Key exposure checks (must all return zero hits)

- `grep -ri "service_role" apps/web` (source and config, excluding `node_modules`).
- `grep -r "SUPABASE_SERVICE_ROLE_KEY" apps/web`.
- No env var named `VITE_*SERVICE*` anywhere (Vite inlines every `VITE_` var into the public bundle).
- After `npm run build -w apps/web`: `grep -ri "service_role" apps/web/dist` returns nothing.
- `.env`, `.env.local` and any file containing real keys are git-ignored; only `.env.example` (empty values) is committed.

## Advice

- Prefer a small number of clear tables (`games`, `game_snapshots`, `game_passes`, `keywords`, `keyword_signals`, `opportunity_scores`) over premature generalization.
- Keep raw API payloads in a `jsonb` column (`raw`) on snapshot tables for re-scoring later, but never index whole `jsonb` blobs.
- Use views (`create or replace view`) with `security_invoker = true` for UI read models so RLS still applies.
- When unsure whether a statement is idempotent, mentally run the file twice; if the second run would error or duplicate data, fix it.

## Forbidden Actions

- Editing, renaming, or deleting a migration file that has already been committed/applied.
- `drop table`, `drop column`, `truncate`, or bulk `delete` in a migration without explicit user confirmation for that specific statement.
- Running `supabase db reset`, `supabase db push`, or any SQL against a **remote/production** project without explicit user confirmation.
- Creating any table in `public` without RLS enabled.
- Granting `insert`/`update`/`delete` policies to `anon` or `authenticated`.
- Referencing `SUPABASE_SERVICE_ROLE_KEY` (or any service-role JWT) in `apps/web`, or naming any secret with a `VITE_` prefix.
- Using `int`/`integer` for Roblox IDs, or FKs without an explicit `on delete` action.

## Required from User

- Supabase project ref and confirmation before any remote `db push`.
- Whether the Supabase CLI + Docker local stack is available for local verification.
- Explicit approval for any destructive schema change (drops, type narrowing, data deletion).
