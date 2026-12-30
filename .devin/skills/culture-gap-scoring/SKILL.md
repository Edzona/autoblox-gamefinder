---
name: culture-gap-scoring
description: Implement or change BloxRadar scoring math — Micro-Breakout Velocity, Visit Efficiency, Clone Saturation (keyword_clones_14d), and the Untapped Meme Gap Score V_ext * (1 / (1 + log10(1 + S_rbx))) — as pure, versioned, unit-tested functions.
argument-hint: "[metric name]"
allowed-tools:
  - read
  - grep
  - glob
  - edit
---

# Culture Gap Scoring

Use this skill whenever you create, modify, or consume any score/metric in `workers/ingest/src/scoring/` (or any SQL/view that re-computes these metrics).

## Procedure

1. **Read the contract below and the current implementation** (`workers/ingest/src/scoring/*.ts` and their `*.test.ts`). The formulas in this file are the source of truth; code must match them exactly.
2. **Implement every metric as a pure function** with explicit typed inputs and a `number | null` output (`null` = "not computable", never silently `0`). No I/O, no `Date.now()` inside — pass timestamps in.
3. **Keep all tunable constants in one module** (`src/scoring/constants.ts`) exported as a frozen object together with `SCORE_VERSION`.
4. **Write the edge-case tests first** (see *Specifications → Required tests*), then implement until green.
5. **If you change any formula or constant:** bump `SCORE_VERSION`, update this skill file in the same change, and persist `score_version` alongside every stored score so historical rows stay interpretable.
6. **Verify:** `npm test -w workers/ingest` and `npx tsc --noEmit -p workers/ingest` both pass.

## Specifications

`SCORE_VERSION = "v1"`. All inputs may be `null`/`undefined` when the upstream API omitted them. Any `NaN`, `Infinity`, or negative count input is treated as invalid → output `null` (never throw inside scoring; the caller logs).

### 0. Title normalization & tokens — `normalizeTitle(title) → string`, `titleTokens(title) → string[]`

- `normalizeTitle`: Unicode NFKC → lowercase → remove bracketed tags (`[...]`, `(...)`, `【...】`) → remove emoji/pictographs and punctuation (replace with space) → collapse whitespace → trim.
- `titleTokens`: split `normalizeTitle` on spaces, drop tokens with length < 2 and tokens in `STOPWORDS` (`the, a, an, of, and, or, in, on, for, to, new, update, upd, beta, alpha, free`), deduplicate preserving order.
- Empty/whitespace/emoji-only title → `normalizeTitle = ""`, `titleTokens = []`.

### 1. Micro-Breakout Velocity — `microBreakoutVelocity(prev, curr) → number | null`

Inputs: two snapshots `{ visits: number|null, capturedAt: Date }` of the same universe.

```
Δt_h      = (curr.capturedAt − prev.capturedAt) in hours
Δvisits   = max(0, curr.visits − prev.visits)              // counter corrections clamp to 0
rate      = Δvisits / Δt_h                                  // visits per hour
MBV       = (rate * 24) / max(prev.visits, VISIT_FLOOR)     // relative daily growth, floored
```

- `VISIT_FLOOR = 1000` (prevents tiny games from producing huge ratios).
- `null` when: either `visits` is null/invalid, `Δt_h < MIN_WINDOW_H` (`MIN_WINDOW_H = 6`), or `Δt_h ≤ 0`.
- `0 visits` in both snapshots → `MBV = 0` (valid, computable).

### 2. Visit Efficiency — `visitEfficiency({ visits, favoritedCount, upVotes, downVotes }) → number | null`

```
approval  = (up + VOTE_PRIOR) / (up + down + 2 * VOTE_PRIOR)   // Bayesian-smoothed, ∈ (0,1)
favPer1k  = favoritedCount / visits * 1000
VE        = approval * favPer1k
```

- `VOTE_PRIOR = 10`. Null `upVotes`/`downVotes` are treated as `0` (so missing votes → `approval = 0.5`).
- `visits` null, `0`, or invalid → `VE = null` (divide-by-zero guard; a 0-visit game has no efficiency, not zero efficiency).
- `favoritedCount` null → `VE = null`.

### 3. Clone Saturation — `keyword_clones_14d` (`S_rbx`)

For a keyword `k` with tokens `T_k = titleTokens(k)`:

```
S_rbx(k) = count of DISTINCT universe_id where
           game.created_at ≥ as_of − 14 days
       AND game.created_at ≤ as_of
       AND ( similarity(game.name_norm, normalizeTitle(k)) ≥ CLONE_SIM_THRESHOLD
             OR T_k ⊆ titleTokens(game.name) )
```

- `CLONE_SIM_THRESHOLD = 0.40` (pg_trgm `similarity`). The SQL implementation must use the same threshold and window.
- `T_k = []` (empty keyword tokens) → `S_rbx = null` (keyword cannot be matched; it must not be reported as "untapped").
- Games whose `titleTokens` is `[]` never match via the token rule (they may still match via similarity only if `name_norm ≠ ""`).
- `S_rbx` is an integer ≥ 0; the TS helper `countKeywordClones(keyword, games, asOf)` must reproduce the SQL result for the same fixture.

### 4. External Velocity — `externalVelocity({ trendsRecent7d, trendsPrior7d, kymScore }) → number | null` (`V_ext`, range [0, 100])

```
T_mean_recent = mean(trendsRecent7d)            // Google Trends interest, each value 0..100
T_mean_prior  = mean(trendsPrior7d)
momentum      = clamp(T_mean_recent / max(T_mean_prior, 1), 0, 3) / 3    // ∈ [0,1]
T             = T_mean_recent * momentum                                 // ∈ [0,100]
V_ext         = clamp(W_TRENDS * T + W_KYM * K, 0, 100)
```

- `W_TRENDS = 0.7`, `W_KYM = 0.3`; `K = kymScore` ∈ [0, 100] (defined by the KYM ingestion job; clamp if outside).
- If only one source is available, `V_ext` = that source's value (`T` or `K`) alone (weights renormalize to 1).
- Both sources missing → `null`. Empty arrays count as missing.

### 5. Untapped Meme Gap Score — `gapScore(V_ext, S_rbx) → number | null`

```
Gap = V_ext * (1 / (1 + log10(1 + S_rbx)))
```

- `V_ext` null or `S_rbx` null → `null`. `S_rbx < 0`, `NaN`, non-finite → `null`.
- In the gap radar (§10): `V_ext = velocity_score` (score version `tv1`) and
  `S_rbx = matched_game_count` — the count of DISTINCT matched games
  (`trend_roblox_matches`) whose `roblox_created_at` is within the last
  `GAP_MATCH_WINDOW_DAYS = 14` days, as computed by `v_untapped_meme_gaps`.
- `S_rbx = 0` → `Gap = V_ext` (fully untapped). The log term is always ≥ 0, so no divide-by-zero is possible for valid input.

Reference values (tests must assert within `1e-9`):

| V_ext | S_rbx | Gap |
|---|---|---|
| 80 | 0 | 80 |
| 80 | 9 | 40 |
| 80 | 99 | 26.666666666666668 |
| 80 | 999 | 20 |
| 0 | 50 | 0 |
| null | 5 | null |
| 50 | null | null |
| 50 | -1 | null |

### Required tests (every case must exist in `*.test.ts`)

- `normalizeTitle` / `titleTokens`: emoji-only title, bracket tags (`"[UPDATE] Skibidi Tower (NEW!)"` → tokens `["skibidi","tower"]`), stopword-only title → `[]`, empty string, full-width characters (NFKC).
- MBV: 0 visits both snapshots → 0; null visits → null; negative Δvisits → 0; Δt below 6 h → null; Δt = 0 → null; tiny game uses `VISIT_FLOOR`.
- VE: 0 visits → null; null votes → approval 0.5; null favorites → null; large-number sanity.
- Clone saturation: empty keyword tokens → null; game created 15 days ago excluded; game created exactly 14 days ago included; duplicate universe counted once; game with empty title tokens.
- V_ext: only trends, only KYM, both missing → null, prior mean 0 (uses floor of 1), clamping above 100.
- Gap: every row of the reference table above, plus `NaN` and `Infinity` inputs → null.

### 6. CCU Growth 48h — `ccuGrowth48h(base, curr) → number | null`

```
ccu_growth_48h = (curr.playing − base.playing) / max(base.playing, CCU_FLOOR)
```

- `base` = latest snapshot with `captured_at ∈ [curr.captured_at − 72h, curr.captured_at − 48h]`; `CCU_BASELINE_H = 48`, `CCU_BASELINE_MAX_H = 72`.
- `CCU_FLOOR = 10`. Negative growth is allowed (it is a real signal, clamped only inside `opportunityScore`).
- `null` when: no base snapshot in the window, or either `playing` is null/invalid.

### 7. Per-game Clone Saturation — `keyword_clones_14d` per game

For a game `g` whose own title is the keyword (`T_g = titleTokens(g.name)`):

```
S_rbx(g) = count of DISTINCT other.universe_id where
           other.universe_id ≠ g.universe_id
       AND other.roblox_created_at ∈ [as_of − 14 days, as_of]
       AND ( similarity(other.name_norm, g.name_norm) ≥ 0.40  (other.name_norm ≠ '')
             OR T_g ⊆ other.name_tokens (other.name_tokens ≠ []) )
```

- `cardinality(g.name_tokens) = 0` → `null` (unmatchable title is not "untapped").
- Implemented in SQL inside `public.refresh_game_scores()`; the TS `countKeywordClones` helper covers the keyword form of the same rule (§3) — the per-game form substitutes the game's own tokens/norm for the keyword's.

### 8. Micro-Breakout detector — `isMicroBreakout({ccuNow, mbv, ccuGrowth48h}, thresholds)`

```
rising = ccuNow ≥ minCcu AND (mbv ≥ minMbv OR ccuGrowth48h ≥ minCcuGrowth)
```

- Provisional defaults (user-tunable via env, no SCORE_VERSION bump needed to tune): `RISING_MIN_CCU=50`, `RISING_MIN_MBV=0.05`, `RISING_MIN_CCU_GROWTH=0.5`.
- Returns `{ rising, reasons }` listing the conditions satisfied; a `null` input simply cannot satisfy its condition.

### 9. Opportunity Score v1 — `opportunityScore({ccuGrowth48h, mbv, visitEfficiency, keywordClones14d}) → number | null` (approved by user 2026-12-28)

```
opp = 100 * ( 0.4 * min(max(ccu_growth_48h, 0), 3) / 3
            + 0.3 * min(mbv / 0.5, 1)
            + 0.3 * min(visit_efficiency / 50, 1) )
      * ( 1 / (1 + log10(1 + keyword_clones_14d)) )
```

- Any input `null`/invalid (or `keyword_clones_14d < 0`) → `null`.
- `mbv` and `visit_efficiency` are ≥ 0 by construction, so only `min()` caps are needed for them.
- Weights `{growth 0.4, mbv 0.3, ve 0.3}` and caps `{growth 3, mbv 0.5, ve 50}` live in `constants.ts` (`OPP_WEIGHT_*`, `OPP_CAP_*`); the SQL in `refresh_game_scores()` must mirror this formula exactly.

### Additional required tests (§6–§9)

- `ccuGrowth48h`: CCU_FLOOR use, missing base → null, negative growth, gap outside [48h,72h] → null.
- `isMicroBreakout`: all boundary values, rising via growth-only and mbv-only, null inputs → not rising.
- `opportunityScore`: null propagation per input, cap saturation (=100 at all-caps, 0 clones), saturation penalty, one hand-computed value.
- `extractBigrams`: empty, single token, dedupe. `trigramSimilarity`: identical → 1, disjoint → 0, `similarity('word','two words') = 0.36363637` (pg_trgm reference value).
- `countKeywordClones`: keyword `"+1"` → tokens `[]` → `null`.

### 10. Trend `velocity_score` (tv1, rising-query form) — approved 2026-12-30

`TREND_SCORE_VERSION = "tv1"`. Constants: `KYM_DECAY_DAYS = 7`,
`RISE_PCT_CAP = 5000`, `TREND_REGIONS = ["US","ID","BR","JP"]`,
`REGION_BREADTH_BASE = 0.75`, `REGION_BREADTH_WEIGHT = 0.25`,
`GAP_MATCH_WINDOW_DAYS = 14`.

```
K = 100 * exp(-max(0, age_days) / KYM_DECAY_DAYS)          // kymScore = recency decay
    age_days = (now − kym_pubDate) / 86400000; invalid date → null

per rising query q:  breakout ("Breakout" value) → 100
                     risePct null / < 0 → null
                     else min(100, 100 * log10(1 + risePct) / log10(1 + RISE_PCT_CAP))
                     // risePct in percent units (1250 = "+1,250%")

T = maxRegionScore * (REGION_BREADTH_BASE + REGION_BREADTH_WEIGHT * regions_rising / 4)
    // maxRegionScore = max over regions of the best non-null query score;
    // regions_rising = distinct regions with a score, clamped to ≤ 4;
    // no region with a score → null

velocity_score = both null → null
                 only one present → that value
                 else clamp(W_TRENDS * T + W_KYM * K, 0, 100)
```

- `TREND_MATCH_SIM_THRESHOLD = 0.30` — trigram threshold for trend↔game
  matching in `public.match_trends_to_roblox()` (distinct from the 0.40
  `CLONE_SIM_THRESHOLD` used for clone saturation).
- `TREND_NOISE_TOKENS = ["meme","memes","trend","trending","tiktok","explained","meaning","roblox"]`
  — stripped from the leading/trailing edges of `canonicalTerm(raw)`
  (never to empty; see `workers/ingest/src/trends/normalize.ts`).

## Advice

- Rank opportunities by `Gap`, but always display the inputs (`V_ext`, `S_rbx`, MBV, VE) next to it so users can sanity-check the score.
- Prefer computing `S_rbx` in SQL (pg_trgm index) and the rest in TypeScript; keep a cross-check test that the TS helper matches the SQL definition on a fixture.
- Use `Math.log10` and avoid manual float tricks; compare floats in tests with `toBeCloseTo(x, 9)`.
- Keep scores explainable: a stored score row should include `score_version`, all inputs, and `computed_at`.

## Forbidden Actions

- Changing any formula, constant, threshold, or window without bumping `SCORE_VERSION` and updating this file.
- Returning `0` where the contract says `null` (missing data must never look like a real low/high score).
- Performing I/O, reading the clock, or using randomness inside scoring functions.
- Shipping a scoring function without the required edge-case tests.
- Presenting scores to users as predictions with guaranteed outcomes; they are heuristics.

## Required from User

- Approval of any change to weights (`W_TRENDS`, `W_KYM`), `VISIT_FLOOR`, `VOTE_PRIOR`, `CLONE_SIM_THRESHOLD`, or the 14-day window.
- Definition/approval of the KYM `kymScore` (0–100) derivation when the KYM job is built.
- Any business thresholds (e.g. "Gap ≥ 60 = hot opportunity") used for alerts or UI badges.
