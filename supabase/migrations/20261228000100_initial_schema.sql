-- BloxRadar Wave 1: initial schema — games, snapshots, passes, scores, media trends, matches.
-- Idempotent: safe to run multiple times (see /supabase-schema-guard patterns).
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

-- ---------------------------------------------------------------------------
-- shared updated_at trigger function
-- ---------------------------------------------------------------------------
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- games
-- ---------------------------------------------------------------------------
create table if not exists public.games (
  universe_id        bigint primary key,
  root_place_id      bigint not null,
  name               text   not null,
  name_norm          text   not null default '',
  name_tokens        text[] not null default '{}',
  creator_id         bigint,
  creator_type       text,
  genre              text,
  roblox_created_at  timestamptz,
  roblox_updated_at  timestamptz,
  discovered_via     text,
  discovery_keyword  text,
  passes_enriched_at timestamptz,
  first_seen_at      timestamptz not null default now(),
  last_seen_at       timestamptz not null default now(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

do $$ begin
  alter table public.games
    add constraint games_creator_type_chk check (creator_type in ('User','Group'));
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.games
    add constraint games_discovered_via_chk
      check (discovered_via in ('seed_place','keyword_search','manual'));
exception when duplicate_object then null; end $$;

create index if not exists games_name_lower_trgm_idx
  on public.games using gin ((lower(name)) extensions.gin_trgm_ops);
create index if not exists games_name_norm_trgm_idx
  on public.games using gin (name_norm extensions.gin_trgm_ops);
create index if not exists games_name_tokens_idx
  on public.games using gin (name_tokens);
create index if not exists games_roblox_created_at_idx
  on public.games (roblox_created_at);

drop trigger if exists games_touch_updated_at on public.games;
create trigger games_touch_updated_at before update on public.games
  for each row execute function public.touch_updated_at();

alter table public.games enable row level security;
drop policy if exists "games_public_read" on public.games;
create policy "games_public_read" on public.games
  for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.games from anon, authenticated;

-- ---------------------------------------------------------------------------
-- game_snapshots
-- ---------------------------------------------------------------------------
create table if not exists public.game_snapshots (
  universe_id       bigint not null references public.games (universe_id) on delete cascade,
  captured_at       timestamptz not null,
  playing           integer,
  visits            bigint,
  favorited_count   bigint,
  up_votes          bigint,
  down_votes        bigint,
  roblox_created_at timestamptz,
  roblox_updated_at timestamptz,
  raw               jsonb,
  primary key (universe_id, captured_at)
);

do $$ begin
  alter table public.game_snapshots
    add constraint game_snapshots_playing_nn check (playing >= 0);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.game_snapshots
    add constraint game_snapshots_visits_nn check (visits >= 0);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.game_snapshots
    add constraint game_snapshots_favorited_nn check (favorited_count >= 0);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.game_snapshots
    add constraint game_snapshots_up_votes_nn check (up_votes >= 0);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.game_snapshots
    add constraint game_snapshots_down_votes_nn check (down_votes >= 0);
exception when duplicate_object then null; end $$;

create index if not exists idx_snapshots_game_time
  on public.game_snapshots (universe_id, captured_at desc);

alter table public.game_snapshots enable row level security;
drop policy if exists "game_snapshots_public_read" on public.game_snapshots;
create policy "game_snapshots_public_read" on public.game_snapshots
  for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.game_snapshots from anon, authenticated;

-- ---------------------------------------------------------------------------
-- game_passes
-- ---------------------------------------------------------------------------
create table if not exists public.game_passes (
  game_pass_id   bigint primary key,
  universe_id    bigint not null references public.games (universe_id) on delete cascade,
  product_id     bigint,
  name           text not null,
  price          integer,
  is_for_sale    boolean not null default false,
  pass_created_at timestamptz,
  pass_updated_at timestamptz,
  first_seen_at  timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  raw            jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

do $$ begin
  alter table public.game_passes
    add constraint game_passes_price_nn check (price >= 0);
exception when duplicate_object then null; end $$;

create index if not exists game_passes_universe_id_idx
  on public.game_passes (universe_id);

drop trigger if exists game_passes_touch_updated_at on public.game_passes;
create trigger game_passes_touch_updated_at before update on public.game_passes
  for each row execute function public.touch_updated_at();

alter table public.game_passes enable row level security;
drop policy if exists "game_passes_public_read" on public.game_passes;
create policy "game_passes_public_read" on public.game_passes
  for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.game_passes from anon, authenticated;

-- ---------------------------------------------------------------------------
-- game_scores
-- ---------------------------------------------------------------------------
create table if not exists public.game_scores (
  universe_id               bigint not null references public.games (universe_id) on delete cascade,
  score_version             text not null,
  computed_at               timestamptz not null,
  snapshot_captured_at      timestamptz,
  ccu_now                   integer,
  ccu_growth_48h            double precision,
  micro_breakout_velocity   double precision,
  visit_efficiency          double precision,
  pass_count                integer,
  avg_pass_price            numeric(12,2),
  keyword_clones_14d        integer,
  opportunity_score         double precision,
  primary key (universe_id, score_version)
);

create index if not exists game_scores_opportunity_idx
  on public.game_scores (opportunity_score desc nulls last);

alter table public.game_scores enable row level security;
drop policy if exists "game_scores_public_read" on public.game_scores;
create policy "game_scores_public_read" on public.game_scores
  for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.game_scores from anon, authenticated;

-- ---------------------------------------------------------------------------
-- media_trends
-- ---------------------------------------------------------------------------
create table if not exists public.media_trends (
  id            bigint generated always as identity primary key,
  term          text not null,
  term_norm     text not null,
  source        text not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

do $$ begin
  alter table public.media_trends
    add constraint media_trends_source_chk
      check (source in ('seed','kym','google_trends','manual'));
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.media_trends
    add constraint media_trends_term_norm_key unique (term_norm);
exception when duplicate_object then null; end $$;

create index if not exists media_trends_term_lower_trgm_idx
  on public.media_trends using gin ((lower(term)) extensions.gin_trgm_ops);
create index if not exists media_trends_term_norm_trgm_idx
  on public.media_trends using gin (term_norm extensions.gin_trgm_ops);

drop trigger if exists media_trends_touch_updated_at on public.media_trends;
create trigger media_trends_touch_updated_at before update on public.media_trends
  for each row execute function public.touch_updated_at();

alter table public.media_trends enable row level security;
drop policy if exists "media_trends_public_read" on public.media_trends;
create policy "media_trends_public_read" on public.media_trends
  for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.media_trends from anon, authenticated;

-- ---------------------------------------------------------------------------
-- trend_roblox_matches
-- ---------------------------------------------------------------------------
create table if not exists public.trend_roblox_matches (
  trend_id    bigint not null references public.media_trends (id) on delete cascade,
  universe_id bigint not null references public.games (universe_id) on delete cascade,
  similarity  real,
  match_type  text not null,
  matched_at  timestamptz not null default now(),
  primary key (trend_id, universe_id)
);

do $$ begin
  alter table public.trend_roblox_matches
    add constraint trend_roblox_matches_similarity_chk
      check (similarity between 0 and 1);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.trend_roblox_matches
    add constraint trend_roblox_matches_match_type_chk
      check (match_type in ('trigram','token_subset'));
exception when duplicate_object then null; end $$;

create index if not exists trend_roblox_matches_universe_id_idx
  on public.trend_roblox_matches (universe_id);

alter table public.trend_roblox_matches enable row level security;
drop policy if exists "trend_roblox_matches_public_read" on public.trend_roblox_matches;
create policy "trend_roblox_matches_public_read" on public.trend_roblox_matches
  for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.trend_roblox_matches from anon, authenticated;

-- ---------------------------------------------------------------------------
-- refresh_game_scores: recompute the v1 score read model
-- ---------------------------------------------------------------------------
create or replace function public.refresh_game_scores(p_as_of timestamptz default now())
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rows integer := 0;
begin
  with ranked as (
    select
      g.universe_id,
      g.name_norm,
      g.name_tokens,
      g.passes_enriched_at,
      s.captured_at,
      s.playing,
      s.visits,
      s.favorited_count,
      s.up_votes,
      s.down_votes,
      row_number() over (
        partition by g.universe_id
        order by s.captured_at desc
      ) as rn
    from public.games g
    join public.game_snapshots s on s.universe_id = g.universe_id
    where s.captured_at <= p_as_of
  ),
  curr as (
    select * from ranked where rn = 1
  ),
  base as (
    select distinct on (c.universe_id)
      c.universe_id,
      s.captured_at,
      s.playing,
      s.visits
    from curr c
    join public.game_snapshots s
      on s.universe_id = c.universe_id
     and s.captured_at <= c.captured_at - interval '48 hours'
     and s.captured_at >= c.captured_at - interval '72 hours'
    order by c.universe_id, s.captured_at desc
  ),
  metrics as (
    select
      c.universe_id,
      c.captured_at as snapshot_captured_at,
      c.playing as ccu_now,
      case
        when b.playing is not null and c.playing is not null then
          (c.playing - b.playing)::double precision / greatest(b.playing, 10)::double precision
        else null
      end as ccu_growth_48h,
      case
        when b.visits is null or c.visits is null then null
        when (extract(epoch from (c.captured_at - b.captured_at)) / 3600.0) < 6 then null
        else
          (greatest(0, c.visits - b.visits)::double precision
            / (extract(epoch from (c.captured_at - b.captured_at)) / 3600.0)
            * 24.0)
          / greatest(b.visits, 1000)::double precision
      end as micro_breakout_velocity,
      case
        when c.visits is null or c.visits <= 0 then null
        when c.favorited_count is null then null
        else
          ((coalesce(c.up_votes, 0) + 10)::double precision
            / (coalesce(c.up_votes, 0) + coalesce(c.down_votes, 0) + 20)::double precision)
          * (c.favorited_count::double precision / c.visits::double precision * 1000.0)
      end as visit_efficiency,
      case
        when c.passes_enriched_at is null then null
        else (
          select count(*)::integer from public.game_passes p
          where p.universe_id = c.universe_id and p.is_for_sale
        )
      end as pass_count,
      case
        when c.passes_enriched_at is null then null
        else (
          select avg(p.price)::numeric(12,2) from public.game_passes p
          where p.universe_id = c.universe_id and p.is_for_sale and p.price is not null
        )
      end as avg_pass_price,
      case
        when cardinality(c.name_tokens) = 0 then null
        else (
          select count(distinct g2.universe_id)::integer
          from public.games g2
          where g2.universe_id <> c.universe_id
            and g2.roblox_created_at between p_as_of - interval '14 days' and p_as_of
            and (
              (g2.name_norm <> '' and extensions.similarity(g2.name_norm, c.name_norm) >= 0.40)
              or (cardinality(g2.name_tokens) > 0 and g2.name_tokens @> c.name_tokens)
            )
        )
      end as keyword_clones_14d
    from curr c
    left join base b on b.universe_id = c.universe_id
  ),
  scored as (
    select
      m.*,
      case
        when m.ccu_growth_48h is null
          or m.micro_breakout_velocity is null
          or m.visit_efficiency is null
          or m.keyword_clones_14d is null then null
        else
          100.0 * (
            0.4 * least(greatest(m.ccu_growth_48h, 0.0), 3.0) / 3.0
            + 0.3 * least(m.micro_breakout_velocity / 0.5, 1.0)
            + 0.3 * least(m.visit_efficiency / 50.0, 1.0)
          ) * (1.0 / (1.0 + log(1.0 + m.keyword_clones_14d::double precision)))
      end as opportunity_score
    from metrics m
  ),
  upserted as (
    insert into public.game_scores (
      universe_id, score_version, computed_at, snapshot_captured_at,
      ccu_now, ccu_growth_48h, micro_breakout_velocity, visit_efficiency,
      pass_count, avg_pass_price, keyword_clones_14d, opportunity_score
    )
    select
      universe_id, 'v1', p_as_of, snapshot_captured_at,
      ccu_now, ccu_growth_48h, micro_breakout_velocity, visit_efficiency,
      pass_count, avg_pass_price, keyword_clones_14d, opportunity_score
    from scored
    on conflict (universe_id, score_version) do update set
      computed_at              = excluded.computed_at,
      snapshot_captured_at     = excluded.snapshot_captured_at,
      ccu_now                  = excluded.ccu_now,
      ccu_growth_48h           = excluded.ccu_growth_48h,
      micro_breakout_velocity  = excluded.micro_breakout_velocity,
      visit_efficiency         = excluded.visit_efficiency,
      pass_count               = excluded.pass_count,
      avg_pass_price           = excluded.avg_pass_price,
      keyword_clones_14d       = excluded.keyword_clones_14d,
      opportunity_score        = excluded.opportunity_score
    returning 1
  )
  select count(*) into v_rows from upserted;
  return v_rows;
end $$;

revoke execute on function public.refresh_game_scores(timestamptz) from public, anon, authenticated;
grant execute on function public.refresh_game_scores(timestamptz) to service_role;
