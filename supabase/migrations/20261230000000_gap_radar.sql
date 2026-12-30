-- BloxRadar Wave 2: Culture-to-Roblox Gap Radar — media_trends enrichment
-- columns, match_trends_to_roblox(), and the v_untapped_meme_gaps read view.
-- Idempotent: safe to run multiple times (see /supabase-schema-guard patterns).
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

-- ---------------------------------------------------------------------------
-- media_trends: trend-velocity + ip-risk columns
-- ---------------------------------------------------------------------------
alter table public.media_trends add column if not exists sources text[] not null default '{}';
alter table public.media_trends add column if not exists origin_date timestamptz;
alter table public.media_trends add column if not exists summary text;
alter table public.media_trends add column if not exists url text;
alter table public.media_trends add column if not exists regions text[] not null default '{}';
alter table public.media_trends add column if not exists kym_score double precision;
alter table public.media_trends add column if not exists trends_score double precision;
alter table public.media_trends add column if not exists velocity_score double precision;
alter table public.media_trends add column if not exists trend_score_version text;
alter table public.media_trends add column if not exists velocity_computed_at timestamptz;
alter table public.media_trends add column if not exists ip_risk_flag text;
alter table public.media_trends add column if not exists ip_risk_source text;
alter table public.media_trends add column if not exists ip_risk_reason text;
alter table public.media_trends add column if not exists ip_risk_classified_at timestamptz;

do $$ begin
  alter table public.media_trends
    add constraint media_trends_velocity_score_chk
      check (velocity_score between 0 and 100);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.media_trends
    add constraint media_trends_kym_score_chk
      check (kym_score between 0 and 100);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.media_trends
    add constraint media_trends_trends_score_chk
      check (trends_score between 0 and 100);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.media_trends
    add constraint media_trends_ip_risk_flag_chk
      check (ip_risk_flag in ('LOW_RISK','MEDIUM_RISK','HIGH_RISK'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.media_trends
    add constraint media_trends_ip_risk_source_chk
      check (ip_risk_source in ('gemini','rules'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.media_trends
    add constraint media_trends_sources_chk
      check (sources <@ array['seed','kym','google_trends','manual']::text[]);
exception when duplicate_object then null; end $$;

create index if not exists media_trends_velocity_score_idx
  on public.media_trends (velocity_score desc nulls last);
create index if not exists media_trends_last_seen_at_idx
  on public.media_trends (last_seen_at);

-- ---------------------------------------------------------------------------
-- match_trends_to_roblox: trigram-match trends to games and upsert matches.
-- 0.30 default = TREND_MATCH_SIM_THRESHOLD in culture-gap-scoring (§10),
-- deliberately lower than the 0.40 clone-saturation threshold.
-- ---------------------------------------------------------------------------
create or replace function public.match_trends_to_roblox(min_similarity numeric default 0.3)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rows integer := 0;
begin
  if min_similarity is null or min_similarity < 0 or min_similarity > 1 then
    raise exception 'min_similarity must be between 0 and 1, got %', min_similarity;
  end if;
  with upserted as (
    insert into public.trend_roblox_matches
      (trend_id, universe_id, similarity, match_type, matched_at)
    select
      t.id,
      g.universe_id,
      extensions.similarity(lower(t.term), lower(g.name))::real,
      'trigram',
      now()
    from public.media_trends t
    cross join public.games g
    where extensions.similarity(lower(t.term), lower(g.name)) >= min_similarity
    on conflict (trend_id, universe_id) do update set
      similarity = excluded.similarity,
      match_type = excluded.match_type,
      matched_at = excluded.matched_at
    returning 1
  )
  select count(*) into v_rows from upserted;
  return v_rows;
end $$;

revoke execute on function public.match_trends_to_roblox(numeric) from public, anon, authenticated;
grant execute on function public.match_trends_to_roblox(numeric) to service_role;

-- ---------------------------------------------------------------------------
-- v_untapped_meme_gaps: one row per media_trends row with gap-score inputs.
-- V_ext = velocity_score (tv1); S_rbx = matched_game_count (DISTINCT matched
-- games with roblox_created_at within the last 14 days) — §5/§10 of
-- culture-gap-scoring. gapScore formula mirrored from TS.
-- ---------------------------------------------------------------------------
create or replace view public.v_untapped_meme_gaps
with (security_invoker = true)
as
select
  t.id as trend_id,
  t.term,
  t.term_norm,
  t.source,
  t.sources,
  t.regions,
  t.url,
  t.origin_date,
  t.velocity_score,
  t.trend_score_version,
  t.ip_risk_flag,
  t.ip_risk_source,
  t.last_seen_at,
  coalesce(m.matched_game_count, 0) as matched_game_count,
  coalesce(m.matched_game_count_total, 0) as matched_game_count_total,
  coalesce(s.combined_ccu, 0) as combined_ccu,
  case
    when t.velocity_score is null then null
    else (t.velocity_score
      * (1 / (1 + log(10::numeric,
          (1 + coalesce(m.matched_game_count, 0))::numeric))))::double precision
  end as gap_score
from public.media_trends t
left join lateral (
  select
    count(distinct g.universe_id) filter (
      where g.roblox_created_at between now() - interval '14 days' and now()
    )::integer as matched_game_count,
    count(distinct g.universe_id)::integer as matched_game_count_total
  from public.trend_roblox_matches trm
  join public.games g on g.universe_id = trm.universe_id
  where trm.trend_id = t.id
) m on true
left join lateral (
  select sum(gs.ccu_now)::bigint as combined_ccu
  from public.trend_roblox_matches trm
  join public.game_scores gs
    on gs.universe_id = trm.universe_id and gs.score_version = 'v1'
  where trm.trend_id = t.id
) s on true;

grant select on public.v_untapped_meme_gaps to anon, authenticated;
