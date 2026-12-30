import { SCORING } from "./constants.js";

export interface OpportunityInput {
  ccuGrowth48h: number | null;
  mbv: number | null;
  visitEfficiency: number | null;
  keywordClones14d: number | null;
}

// opportunity_score v1 (approved 2026-12-28); mirrors
// public.refresh_game_scores() in the migration.
export function opportunityScore(input: OpportunityInput): number | null {
  const { ccuGrowth48h, mbv, visitEfficiency, keywordClones14d } = input;
  if (
    ccuGrowth48h === null ||
    mbv === null ||
    visitEfficiency === null ||
    keywordClones14d === null
  ) {
    return null;
  }
  if (
    !Number.isFinite(ccuGrowth48h) ||
    !Number.isFinite(mbv) ||
    !Number.isFinite(visitEfficiency) ||
    !Number.isFinite(keywordClones14d) ||
    keywordClones14d < 0
  ) {
    return null;
  }
  const growthTerm =
    Math.min(Math.max(ccuGrowth48h, 0), SCORING.OPP_CAP_GROWTH) /
    SCORING.OPP_CAP_GROWTH;
  const mbvTerm = Math.min(mbv / SCORING.OPP_CAP_MBV, 1);
  const veTerm = Math.min(visitEfficiency / SCORING.OPP_CAP_VE, 1);
  const weighted =
    SCORING.OPP_WEIGHT_GROWTH * growthTerm +
    SCORING.OPP_WEIGHT_MBV * mbvTerm +
    SCORING.OPP_WEIGHT_VE * veTerm;
  const saturationPenalty = 1 / (1 + Math.log10(1 + keywordClones14d));
  return 100 * weighted * saturationPenalty;
}
