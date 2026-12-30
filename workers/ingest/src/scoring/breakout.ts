export interface BreakoutInput {
  ccuNow: number | null;
  mbv: number | null;
  ccuGrowth48h: number | null;
}

export interface BreakoutThresholds {
  minCcu: number;
  minMbv: number;
  minCcuGrowth: number;
}

export interface BreakoutResult {
  rising: boolean;
  reasons: string[];
}

export function isMicroBreakout(
  input: BreakoutInput,
  thresholds: BreakoutThresholds,
): BreakoutResult {
  const reasons: string[] = [];
  const { ccuNow, mbv, ccuGrowth48h } = input;

  const ccuOk = ccuNow !== null && ccuNow >= thresholds.minCcu;
  if (ccuOk) reasons.push(`ccu_now ${ccuNow} >= ${thresholds.minCcu}`);

  const mbvOk = mbv !== null && mbv >= thresholds.minMbv;
  if (mbvOk) reasons.push(`mbv ${mbv} >= ${thresholds.minMbv}`);

  const growthOk =
    ccuGrowth48h !== null && ccuGrowth48h >= thresholds.minCcuGrowth;
  if (growthOk)
    reasons.push(`ccu_growth_48h ${ccuGrowth48h} >= ${thresholds.minCcuGrowth}`);

  const rising = ccuOk && (mbvOk || growthOk);
  return { rising, reasons: rising ? reasons : [] };
}
