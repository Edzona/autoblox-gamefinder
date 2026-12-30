// BloxRadar Wave 1 SQL verification on PGlite.
// NOT part of the package dependency graph: requires @electric-sql/pglite to be
// installed transiently (`npm i --no-save @electric-sql/pglite` at repo root).
// Usage (from repo root):
//   npx tsx workers/ingest/test/sqlcheck/check.ts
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

const scoring = `${REPO}workers/ingest/src/scoring`;
const imp = (p: string) => import(pathToFileURL(p).href);
const { microBreakoutVelocity, visitEfficiency, ccuGrowth48h, countKeywordClones } =
  await imp(`${scoring}/metrics.ts`);
const { opportunityScore } = await imp(`${scoring}/composite.ts`);
const { trigramSimilarity } = await imp(`${scoring}/normalize.ts`);

const db = new PGlite({ extensions: { pg_trgm } });

const AS_OF = "2026-12-28T12:00:00Z";
const asOf = new Date(AS_OF);
const h = (x: number) => new Date(asOf.getTime() + x * 3_600_000);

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

// Supabase-style roles must exist before the migration's grant/revoke/policy
// statements can reference them.
await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
`);

await apply("migration 0000 (1st)", mig0);
await apply("migration 0100 (1st)", mig1);
await apply("migration 0000 (2nd, idempotency)", mig0);
await apply("migration 0100 (2nd, idempotency)", mig1);

// --- RLS + policies check ---------------------------------------------------
const rls = await db.query<{ relname: string; relrowsecurity: boolean }>(`
  select relname, relrowsecurity from pg_class
  where relnamespace = 'public'::regnamespace
    and relname in ('games','game_snapshots','game_passes','game_scores',
                    'media_trends','trend_roblox_matches')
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
const pols = await db.query<{ tablename: string; policyname: string }>(`
  select tablename, policyname from pg_policies
  where schemaname = 'public' order by tablename;
`);
console.log("[policies]");
for (const p of pols.rows) console.log(`  ${p.tablename}: ${p.policyname}`);

// --- fixture data ------------------------------------------------------------
// A: 101 enriched passes, has 48h-base snapshot
// B: 102 created 8d ago, title is a token-superset clone of A
// C: 103 created 3d ago, dissimilar name (not a clone of A)
// D: 104 created 20d ago, similar name to A but outside the 14d window
// E: 105 passes_enriched_at NULL -> pass stats must be null; only 1 snapshot
await db.exec(`
  insert into public.games
    (universe_id, root_place_id, name, name_norm, name_tokens, creator_type,
     roblox_created_at, discovered_via, passes_enriched_at) values
    (101, 1001, 'Skibidi Tower', 'skibidi tower', '{skibidi,tower}',
     'Group', '2026-11-01T00:00:00Z', 'keyword_search', '2026-12-27T00:00:00Z'),
    (102, 1002, 'Skibidi Tower Defense Mega', 'skibidi tower defense mega',
     '{skibidi,tower,defense,mega}', 'Group', '2026-12-20T00:00:00Z',
     'keyword_search', null),
    (103, 1003, 'Brainrot RNG Simulator', 'brainrot rng simulator',
     '{brainrot,rng,simulator}', 'Group', '2026-12-25T00:00:00Z',
     'keyword_search', null),
    (104, 1004, 'Skibidi Tower Obby', 'skibidi tower obby',
     '{skibidi,tower,obby}', 'Group', '2026-12-08T00:00:00Z',
     'keyword_search', null),
    (105, 1005, 'Quiet Fishing Game', 'quiet fishing game',
     '{quiet,fishing,game}', 'User', '2026-10-01T00:00:00Z', 'seed_place', null);

  insert into public.game_snapshots
    (universe_id, captured_at, playing, visits, favorited_count,
     up_votes, down_votes) values
    (101, '${h(-50).toISOString()}', 80, 2450000, 28000, 88000, 9800),
    (101, '${h(0).toISOString()}',   120, 2600000, 30000, 90000, 10000),
    (102, '${h(-50).toISOString()}', 20, 750000, 8500, 1900, 780),
    (102, '${h(0).toISOString()}',   40, 800000, 9000, 2000, 800),
    (103, '${h(-50).toISOString()}', 50, 1150000, 14000, 4800, 990),
    (103, '${h(0).toISOString()}',   75, 1200000, 15000, 5000, 1000),
    (104, '${h(0).toISOString()}',   10, 600000, 4000, 1500, 500),
    (105, '${h(0).toISOString()}',   5, 300000, 1000, 900, 300);

  insert into public.game_passes
    (game_pass_id, universe_id, product_id, name, price, is_for_sale) values
    (50001, 101, 70001, 'VIP', 99, true),
    (50002, 101, 70002, 'Double Cash', 149, true),
    (50003, 101, 70003, 'Retired Pass', 199, false),
    (50004, 102, 70004, 'Starter Pack', 49, true);
`);

const res = await db.query<{ refresh_game_scores: number }>(
  `select public.refresh_game_scores($1::timestamptz) as refresh_game_scores`,
  [AS_OF],
);
console.log(
  `\n[refresh_game_scores] rows upserted: ${res.rows[0]!.refresh_game_scores}`,
);

const scores = await db.query<Record<string, unknown>>(`
  select * from public.game_scores order by universe_id;
`);
console.log("\n[game_scores]");
console.table(scores.rows);

// --- cross-check vs TS scoring functions -------------------------------------
interface Fx {
  universeId: number;
  name: string;
  createdAt: Date;
  base: { playing: number; visits: number; capturedAt: Date } | null;
  curr: {
    playing: number;
    visits: number;
    favoritedCount: number;
    upVotes: number;
    downVotes: number;
    capturedAt: Date;
  };
}
const games: Fx[] = [
  {
    universeId: 101, name: "Skibidi Tower", createdAt: new Date("2026-11-01T00:00:00Z"),
    base: { playing: 80, visits: 2450000, capturedAt: h(-50) },
    curr: { playing: 120, visits: 2600000, favoritedCount: 30000, upVotes: 90000, downVotes: 10000, capturedAt: h(0) },
  },
  {
    universeId: 102, name: "Skibidi Tower Defense Mega", createdAt: new Date("2026-12-20T00:00:00Z"),
    base: { playing: 20, visits: 750000, capturedAt: h(-50) },
    curr: { playing: 40, visits: 800000, favoritedCount: 9000, upVotes: 2000, downVotes: 800, capturedAt: h(0) },
  },
  {
    universeId: 103, name: "Brainrot RNG Simulator", createdAt: new Date("2026-12-25T00:00:00Z"),
    base: { playing: 50, visits: 1150000, capturedAt: h(-50) },
    curr: { playing: 75, visits: 1200000, favoritedCount: 15000, upVotes: 5000, downVotes: 1000, capturedAt: h(0) },
  },
  {
    universeId: 104, name: "Skibidi Tower Obby", createdAt: new Date("2026-12-08T00:00:00Z"),
    base: null,
    curr: { playing: 10, visits: 600000, favoritedCount: 4000, upVotes: 1500, downVotes: 500, capturedAt: h(0) },
  },
  {
    universeId: 105, name: "Quiet Fishing Game", createdAt: new Date("2026-10-01T00:00:00Z"),
    base: null,
    curr: { playing: 5, visits: 300000, favoritedCount: 1000, upVotes: 900, downVotes: 300, capturedAt: h(0) },
  },
];

const byId = new Map(scores.rows.map((r) => [Number(r.universe_id), r]));
const close = (a: unknown, b: number | null, eps = 1e-9): string => {
  if (b === null) return a === null ? "OK" : `MISMATCH sql=${a} ts=null`;
  const an = a === null || a === undefined ? null : Number(a);
  if (an === null) return `MISMATCH sql=null ts=${b}`;
  return Math.abs(an - b) <= eps ? "OK" : `MISMATCH sql=${an} ts=${b}`;
};

console.log("\n[cross-check SQL vs TS]");
for (const g of games) {
  const row = byId.get(g.universeId);
  if (!row) {
    console.log(`  ${g.universeId}: MISSING row`);
    process.exitCode = 1;
    continue;
  }
  const tsGrowth = ccuGrowth48h(
    g.base ? { playing: g.base.playing, capturedAt: g.base.capturedAt } : null,
    { playing: g.curr.playing, capturedAt: g.curr.capturedAt },
  );
  const tsMb = g.base
    ? microBreakoutVelocity(
        { visits: g.base.visits, capturedAt: g.base.capturedAt },
        { visits: g.curr.visits, capturedAt: g.curr.capturedAt },
      )
    : null;
  const tsVe = visitEfficiency({
    visits: g.curr.visits,
    favoritedCount: g.curr.favoritedCount,
    upVotes: g.curr.upVotes,
    downVotes: g.curr.downVotes,
  });
  const others = games
    .filter((o) => o.universeId !== g.universeId)
    .map((o) => ({
      universeId: o.universeId,
      name: o.name,
      createdAt: o.createdAt,
    }));
  const tsClones = countKeywordClones(g.name, others, asOf);
  const tsOpp = opportunityScore({
    ccuGrowth48h: tsGrowth,
    mbv: tsMb,
    visitEfficiency: tsVe,
    keywordClones14d: tsClones,
  });
  const checks: [string, unknown, number | null][] = [
    ["ccu_now", row.ccu_now, g.curr.playing],
    ["ccu_growth_48h", row.ccu_growth_48h, tsGrowth],
    ["mbv", row.micro_breakout_velocity, tsMb],
    ["visit_efficiency", row.visit_efficiency, tsVe],
    ["keyword_clones_14d", row.keyword_clones_14d, tsClones],
    ["opportunity_score", row.opportunity_score, tsOpp],
  ];
  for (const [field, sqlV, tsV] of checks) {
    const verdict = close(sqlV, tsV);
    console.log(
      `  ${g.universeId} ${field}: sql=${sqlV ?? "null"} ts=${tsV ?? "null"} -> ${verdict}`,
    );
    if (verdict !== "OK") process.exitCode = 1;
  }
  const expCount = g.universeId === 101 ? 2 : null;
  const expAvg = g.universeId === 101 ? 124 : null;
  const passOk =
    (row.pass_count ?? null) === expCount &&
    (row.avg_pass_price === null ? null : Number(row.avg_pass_price)) ===
      expAvg;
  console.log(
    `  ${g.universeId} pass_count=${row.pass_count} avg=${row.avg_pass_price} expected=${expCount}/${expAvg} -> ${passOk ? "OK" : "MISMATCH"}`,
  );
  if (!passOk) process.exitCode = 1;
}

// --- trigram cross-check -----------------------------------------------------
console.log("\n[trigram cross-check extensions.similarity vs TS]");
const pairs: [string, string][] = [
  ["skibidi tower", "skibidi tower defense mega"],
  ["word", "two words"],
  ["skibidi tower", "brainrot rng simulator"],
  ["tower defense", "tower defense mega"],
  ["abc", "xyz"],
  ["quiet fishing game", "quiet fishing"],
  ["steal a brainrot", "brainrot steal"],
  ["tycoon", "tycoon simulator"],
  ["rng", "rng simulator"],
  ["skibidi tower", "skibidi tower obby"],
];
for (const [a, b] of pairs) {
  const r = await db.query<{ s: number }>(
    `select extensions.similarity($1, $2) as s`,
    [a, b],
  );
  const sql = r.rows[0]!.s;
  const ts = trigramSimilarity(a, b);
  const ok = Math.abs(sql - ts) < 1e-6;
  console.log(
    `  sim("${a}","${b}") sql=${sql.toFixed(6)} ts=${ts.toFixed(6)} -> ${ok ? "OK" : "MISMATCH"}`,
  );
  if (!ok) process.exitCode = 1;
}

console.log("\ndone.");
await db.close();
