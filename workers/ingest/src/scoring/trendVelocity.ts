import { SCORING } from "./constants.js";

const clamp = (x: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, x));

// §10a — KYM recency: exponential decay of an entry's age in days.
// K = 100 * exp(-age_days / KYM_DECAY_DAYS); a future pubDate scores 100.
export function kymRecencyScore(
  pubDate: Date | null,
  now: Date,
): number | null {
  if (pubDate === null || !Number.isFinite(pubDate.getTime())) return null;
  const ageDays = (now.getTime() - pubDate.getTime()) / 86_400_000;
  if (!Number.isFinite(ageDays)) return null;
  const age = Math.max(0, ageDays); // future pubDate → freshest possible
  return 100 * Math.exp(-age / SCORING.KYM_DECAY_DAYS);
}

// §10b — single rising-query score. `risePct` is in percent units
// (1250 = "+1,250%"); "Breakout" queries score 100.
export function risingQueryScore(input: {
  risePct: number | null;
  breakout: boolean;
}): number | null {
  const { risePct, breakout } = input;
  if (breakout) return 100;
  if (risePct === null || !Number.isFinite(risePct) || risePct < 0) {
    return null;
  }
  return Math.min(
    100,
    (100 * Math.log10(1 + risePct)) / Math.log10(1 + SCORING.RISE_PCT_CAP),
  );
}

// §10c — regional aggregate: best rising-query score per region, then a
// breadth bonus for how many of TREND_REGIONS lit up.
export function trendsScore(
  regionScores: { region: string; score: number | null }[],
): number | null {
  const byRegion = new Map<string, number>();
  for (const { region, score } of regionScores) {
    if (score === null || !Number.isFinite(score)) continue;
    const prev = byRegion.get(region);
    if (prev === undefined || score > prev) byRegion.set(region, score);
  }
  if (byRegion.size === 0) return null;
  const maxRegion = Math.max(...byRegion.values());
  const regionsRising = Math.min(byRegion.size, SCORING.TREND_REGIONS.length);
  const breadth =
    SCORING.REGION_BREADTH_BASE +
    (SCORING.REGION_BREADTH_WEIGHT * regionsRising) /
      SCORING.TREND_REGIONS.length;
  return maxRegion * breadth;
}

// §10d — combined trend velocity (T = Google Trends, K = KYM recency).
// One-sided input passes through as-is; both → weighted sum, clamped [0,100].
export function trendVelocityScore(input: {
  T: number | null;
  K: number | null;
}): number | null {
  const { T, K } = input;
  const t = T !== null && Number.isFinite(T) ? T : null;
  const k = K !== null && Number.isFinite(K) ? K : null;
  if (t === null && k === null) return null;
  if (t !== null && k !== null) {
    return clamp(SCORING.W_TRENDS * t + SCORING.W_KYM * k, 0, 100);
  }
  return clamp((t ?? k)!, 0, 100);
}
