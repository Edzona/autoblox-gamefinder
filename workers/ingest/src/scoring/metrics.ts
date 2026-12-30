import { SCORING } from "./constants.js";
import { normalizeTitle, titleTokens, trigramSimilarity } from "./normalize.js";

function validCount(n: number | null | undefined): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

export interface SnapshotPoint {
  visits: number | null;
  capturedAt: Date;
}

export function microBreakoutVelocity(
  prev: SnapshotPoint,
  curr: SnapshotPoint,
): number | null {
  if (!validCount(prev.visits) || !validCount(curr.visits)) return null;
  const dtH =
    (curr.capturedAt.getTime() - prev.capturedAt.getTime()) / 3_600_000;
  if (!Number.isFinite(dtH) || dtH <= 0) return null;
  if (dtH < SCORING.MIN_WINDOW_H) return null;
  const dVisits = Math.max(0, curr.visits - prev.visits);
  const rate = dVisits / dtH;
  return (rate * 24) / Math.max(prev.visits, SCORING.VISIT_FLOOR);
}

export interface VisitEfficiencyInput {
  visits: number | null;
  favoritedCount: number | null;
  upVotes: number | null;
  downVotes: number | null;
}

export function visitEfficiency(
  input: VisitEfficiencyInput,
): number | null {
  const { visits, favoritedCount, upVotes, downVotes } = input;
  if (!validCount(visits) || visits === 0) return null;
  if (!validCount(favoritedCount)) return null;
  const up = validCount(upVotes) ? upVotes : 0;
  const down = validCount(downVotes) ? downVotes : 0;
  const approval =
    (up + SCORING.VOTE_PRIOR) / (up + down + 2 * SCORING.VOTE_PRIOR);
  const favPer1k = (favoritedCount / visits) * 1000;
  return approval * favPer1k;
}

export interface CcuPoint {
  playing: number | null;
  capturedAt: Date;
}

export function ccuGrowth48h(
  base: CcuPoint | null,
  curr: CcuPoint,
): number | null {
  if (base === null) return null;
  if (!validCount(base.playing) || !validCount(curr.playing)) return null;
  const dtH =
    (curr.capturedAt.getTime() - base.capturedAt.getTime()) / 3_600_000;
  if (!Number.isFinite(dtH)) return null;
  if (dtH < SCORING.CCU_BASELINE_H || dtH > SCORING.CCU_BASELINE_MAX_H) {
    return null;
  }
  return (curr.playing - base.playing) / Math.max(base.playing, SCORING.CCU_FLOOR);
}

export interface ExternalVelocityInput {
  trendsRecent7d?: number[] | null;
  trendsPrior7d?: number[] | null;
  kymScore?: number | null;
}

const clamp = (x: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, x));

export function externalVelocity(
  input: ExternalVelocityInput,
): number | null {
  const { trendsRecent7d, trendsPrior7d, kymScore } = input;

  let t: number | null = null;
  if (Array.isArray(trendsRecent7d) && trendsRecent7d.length > 0) {
    const recent = trendsRecent7d;
    if (!recent.every((v) => Number.isFinite(v))) return null;
    const meanRecent =
      recent.reduce((a, b) => a + b, 0) / recent.length;
    let meanPrior = 0;
    if (Array.isArray(trendsPrior7d) && trendsPrior7d.length > 0) {
      if (!trendsPrior7d.every((v) => Number.isFinite(v))) return null;
      meanPrior =
        trendsPrior7d.reduce((a, b) => a + b, 0) / trendsPrior7d.length;
    }
    const momentum = clamp(meanRecent / Math.max(meanPrior, 1), 0, 3) / 3;
    t = meanRecent * momentum;
  }

  let k: number | null = null;
  if (typeof kymScore === "number" && Number.isFinite(kymScore)) {
    k = clamp(kymScore, 0, 100);
  }

  if (t === null && k === null) return null;
  if (t !== null && k !== null) {
    return clamp(SCORING.W_TRENDS * t + SCORING.W_KYM * k, 0, 100);
  }
  return t !== null ? clamp(t, 0, 100) : k;
}

export function gapScore(
  vExt: number | null,
  sRbx: number | null,
): number | null {
  if (vExt === null || sRbx === null) return null;
  if (!Number.isFinite(vExt) || !Number.isFinite(sRbx)) return null;
  if (sRbx < 0) return null;
  return vExt * (1 / (1 + Math.log10(1 + sRbx)));
}

export interface CloneGameRow {
  universeId: number;
  name: string;
  nameNorm?: string;
  nameTokens?: string[];
  createdAt: Date;
}

export function countKeywordClones(
  keyword: string,
  games: CloneGameRow[],
  asOf: Date,
): number | null {
  const keyTokens = titleTokens(keyword);
  if (keyTokens.length === 0) return null;
  const keyNorm = normalizeTitle(keyword);
  const windowStart = asOf.getTime() - SCORING.CLONE_WINDOW_DAYS * 86_400_000;
  const matched = new Set<number>();
  for (const g of games) {
    const created = g.createdAt.getTime();
    if (!(created >= windowStart && created <= asOf.getTime())) continue;
    const gNorm = g.nameNorm ?? normalizeTitle(g.name);
    const gTokens = g.nameTokens ?? titleTokens(g.name);
    let hit = false;
    if (
      gNorm !== "" &&
      trigramSimilarity(gNorm, keyNorm) >= SCORING.CLONE_SIM_THRESHOLD
    ) {
      hit = true;
    } else if (
      gTokens.length > 0 &&
      keyTokens.every((t) => gTokens.includes(t))
    ) {
      hit = true;
    }
    if (hit) matched.add(g.universeId);
  }
  return matched.size;
}
