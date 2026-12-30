// BloxRadar Wave 2 gap-radar SQL verification on PGlite.
// NOT part of the package dependency graph: requires @electric-sql/pglite to be
// installed transiently (`npm i --no-save @electric-sql/pglite` at repo root).
// Usage (from repo root):
//   npx tsx workers/ingest/test/sqlcheck/check_gap_radar.ts
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

const REPO = fileURLToPath(new URL("../../../..", import.meta.url));
const mig0 = readFileSync(
  `${REPO}/supabase/migrations/20261228000000_enable_extensions.sql`,
  "utf8",
);
const mig1 = readFileSync(
  `${REPO}/supabase/migrations/20261228000100_initial_schema.sql`,
  "utf8",
);
const mig2 = readFileSync(
  `${REPO}/supabase/migrations/20261230000000_gap_radar.sql`,
  "utf8",
);

const scoring = `${REPO}workers/ingest/src/scoring`;
const { gapScore } = await import(
  pathToFileURL(`${scoring}/metrics.ts`).href
);

const db = new PGlite({ extensions: { pg_trgm } });

async function apply(label: string, sql: string) {
  try {
    await db.exec(sql);
    console.log(`[apply] ${label}: OK`);
  } catch (e) {
    console.log(`[apply] ${label}: FAILED — ${(e as Error).message}`);
    process.exitCode = 1;
    throw e;
  }
}

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
`);

await apply("migration 0000 (1st)", mig0);
await apply("migration 0100 (1st)", mig1);
await apply("gap_radar (1st)", mig2);
await apply("gap_radar (2nd, idempotency)", mig2);
await apply("migration 0000 (2nd, idempotency)", mig0);
// KNOWN Wave-1 issue: `add constraint media_trends_term_norm_key unique`
// raises 42P07 (duplicate_table) on re-run, which the `duplicate_object`
// handler does not catch — so the 0100 migration is not fully idempotent.
// The migration file is already applied and must not be edited; the second
// run is attempted and only that exact known failure is tolerated.
try {
  await db.exec(mig1);
  console.log("[apply] migration 0100 (2nd, idempotency): OK");
} catch (e) {
  const msg = (e as Error).message;
  if (msg.includes("media_trends_term_norm_key")) {
    console.log(
      "[apply] migration 0100 (2nd, idempotency): KNOWN-FAIL " +
        "media_trends_term_norm_key already exists (pre-existing Wave-1 " +
        "idempotency gap; unrelated to gap_radar)",
    );
  } else {
    console.log(`[apply] migration 0100 (2nd): FAILED — ${msg}`);
    process.exitCode = 1;
    throw e;
  }
}

// --- RLS still on every public table ----------------------------------------
const rls = await db.query<{ relname: string; relrowsecurity: boolean }>(`
  select relname, relrowsecurity from pg_class
  where relnamespace = 'public'::regnamespace and relkind = 'r'
  order by relname;
`);
console.log("\n[rls]");
for (const r of rls.rows) {
  console.log(`  ${r.relname}: relrowsecurity=${r.relrowsecurity}`);
  if (!r.relrowsecurity) {
    console.log(`  !! RLS NOT ENABLED on ${r.relname}`);
    process.exitCode = 1;
  }
}

// --- fixture data -------------------------------------------------------------
// games: 201 created 3d ago (similar name), 202 created 20d ago (similar name,
// outside 14d window), 203 created 3d ago (dissimilar name)
await db.exec(`
  insert into public.games
    (universe_id, root_place_id, name, name_norm, name_tokens, creator_type,
     roblox_created_at, discovered_via) values
    (201, 2001, 'Six Seven Obby', 'six seven obby', '{six,seven,obby}',
     'Group', now() - interval '3 days', 'keyword_search'),
    (202, 2002, 'Six Seven Tower', 'six seven tower', '{six,seven,tower}',
     'Group', now() - interval '20 days', 'keyword_search'),
    (203, 2003, 'Quiet Fishing Pond', 'quiet fishing pond',
     '{quiet,fishing,pond}', 'User', now() - interval '3 days', 'seed_place');

  insert into public.game_snapshots
    (universe_id, captured_at, playing, visits) values
    (201, now(), 100, 1000),
    (202, now(), 40, 1000),
    (203, now(), 5, 1000);

  insert into public.game_scores
    (universe_id, score_version, computed_at, ccu_now) values
    (201, 'v1', now(), 100),
    (202, 'v1', now(), 40);

  insert into public.media_trends
    (term, term_norm, source, sources, regions, velocity_score,
     trend_score_version, ip_risk_flag, ip_risk_source) values
    ('Six Seven', 'six seven', 'kym', '{kym}', '{US}', 80, 'tv1',
     'LOW_RISK', 'rules'),
    ('No Velocity Thing', 'no velocity thing', 'kym', '{kym}', '{}',
     null, 'tv1', 'LOW_RISK', 'rules');
`);

// --- match_trends_to_roblox ---------------------------------------------------
const m1 = await db.query<{ match_trends_to_roblox: number }>(
  `select public.match_trends_to_roblox(0.3) as match_trends_to_roblox`,
);
console.log(`\n[match_trends_to_roblox] first run: ${m1.rows[0]!.match_trends_to_roblox} rows`);
const m2 = await db.query<{ match_trends_to_roblox: number }>(
  `select public.match_trends_to_roblox(0.3) as match_trends_to_roblox`,
);
console.log(`[match_trends_to_roblox] second run (idempotent): ${m2.rows[0]!.match_trends_to_roblox} rows`);
const matchRows = await db.query<{ trend_id: number; universe_id: number; similarity: number }>(
  `select trend_id, universe_id, similarity from public.trend_roblox_matches order by universe_id`,
);
console.log("[matches]", matchRows.rows);
if (m2.rows[0]!.match_trends_to_roblox !== m1.rows[0]!.match_trends_to_roblox) {
  console.log("  !! second run returned a different row count");
  process.exitCode = 1;
}
const matchCount = await db.query<{ n: number }>(
  `select count(*)::int as n from public.trend_roblox_matches`,
);
if (matchCount.rows[0]!.n !== m1.rows[0]!.match_trends_to_roblox) {
  console.log("  !! re-run inserted duplicates");
  process.exitCode = 1;
}

try {
  await db.query(`select public.match_trends_to_roblox(1.5)`);
  console.log("  !! min_similarity 1.5 did NOT raise");
  process.exitCode = 1;
} catch (e) {
  console.log(`[match] min_similarity=1.5 raised as expected: ${(e as Error).message.split("\n")[0]}`);
}
try {
  await db.query(`select public.match_trends_to_roblox(null)`);
  console.log("  !! min_similarity null did NOT raise");
  process.exitCode = 1;
} catch (e) {
  console.log(`[match] min_similarity=null raised as expected`);
}

// --- v_untapped_meme_gaps ------------------------------------------------------
const view = await db.query<Record<string, unknown>>(`
  select * from public.v_untapped_meme_gaps order by trend_id;
`);
console.log("\n[v_untapped_meme_gaps]");
console.table(view.rows);

const six = view.rows.find((r) => r.term === "Six Seven")!;
const nov = view.rows.find((r) => r.term === "No Velocity Thing")!;

// 'six seven' vs 'six seven obby' / 'six seven tower' similarity >= 0.3?
const matchedCount = Number(six.matched_game_count);
const matchedTotal = Number(six.matched_game_count_total);
const combinedCcu = Number(six.combined_ccu);
const expectedTotal = matchRows.rows.length; // only 'Six Seven' trend matches
console.log(
  `  six seven: matched_game_count=${matchedCount} total=${matchedTotal} combined_ccu=${combinedCcu}`,
);
// 20d-old game (202) must NOT count in the 14d window but DOES count in total
if (matchedTotal >= 1 && matchedCount === matchedTotal - 1) {
  console.log("  14d window exclusion: OK");
} else {
  console.log(`  !! window counts unexpected (recent=${matchedCount}, total=${matchedTotal})`);
  process.exitCode = 1;
}

const tsGap = gapScore(80, matchedCount);
const sqlGap = six.gap_score === null ? null : Number(six.gap_score);
const gapOk =
  tsGap !== null && sqlGap !== null && Math.abs(sqlGap - tsGap) <= 1e-9;
console.log(
  `  gap_score: sql=${sqlGap} ts=${tsGap} -> ${gapOk ? "OK" : "MISMATCH"}`,
);
if (!gapOk) process.exitCode = 1;

const expectedCcu = matchRows.rows.length > 0 ? 140 : 0;
if (matchRows.rows.some((r) => [201, 202].includes(r.universe_id)) && combinedCcu === 140) {
  console.log("  combined_ccu=140: OK");
} else if (!matchRows.rows.some((r) => [201, 202].includes(r.universe_id))) {
  console.log("  note: no similar games matched (similarity below 0.3); ccu check skipped");
  if (combinedCcu !== expectedCcu) process.exitCode = 1;
} else {
  console.log(`  !! combined_ccu=${combinedCcu}, expected 140`);
  process.exitCode = 1;
}

if (nov.gap_score !== null) {
  console.log(`  !! null-velocity trend produced gap_score=${nov.gap_score}`);
  process.exitCode = 1;
} else {
  console.log("  null velocity → gap_score null: OK");
}
if (Number(nov.matched_game_count) !== 0 || Number(nov.matched_game_count_total) !== 0) {
  console.log("  !! unmatched trend reported matches");
  process.exitCode = 1;
}

// --- view as anon role (security_invoker + RLS) -------------------------------
// Supabase grants SELECT on public tables to anon/authenticated via default
// privileges; PGlite has no such defaults, so emulate them for the role test.
await db.exec(`
  grant usage on schema public to anon, authenticated;
  grant select on all tables in schema public to anon, authenticated;
`);
await db.exec(`set role anon;`);
const anonRows = await db.query<{ n: number }>(
  `select count(*)::int as n from public.v_untapped_meme_gaps`,
);
await db.exec(`reset role;`);
console.log(`  anon role read of view: ${anonRows.rows[0]!.n} rows -> OK`);
if (anonRows.rows[0]!.n !== view.rows.length) process.exitCode = 1;

console.log("\ndone.");
await db.close();
