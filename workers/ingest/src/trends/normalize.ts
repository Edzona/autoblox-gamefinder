import { normalizeTitle } from "../scoring/normalize.js";
import { SCORING } from "../scoring/constants.js";
import {
  kymRecencyScore,
  risingQueryScore,
  trendsScore,
  trendVelocityScore,
} from "../scoring/trendVelocity.js";
import type { KymEntry } from "./kym.js";
import type { RisingQuery } from "./googleTrends.js";
import type { SourceWarning } from "./errors.js";

const NOISE = new Set(SCORING.TREND_NOISE_TOKENS);

// canonicalTerm: normalizeTitle, then repeatedly strip leading/trailing noise
// tokens ("meme", "trending", …) — but never to an empty string; if stripping
// would empty it, keep the normalizeTitle result.
export function canonicalTerm(raw: string): string {
  const norm = normalizeTitle(raw);
  if (norm === "") return "";
  const tokens = norm.split(" ");
  let i = 0;
  let j = tokens.length;
  while (i < j && NOISE.has(tokens[i]!)) i++;
  while (j > i && NOISE.has(tokens[j - 1]!)) j--;
  if (j - i <= 0) return norm;
  return tokens.slice(i, j).join(" ");
}

export interface NormalizedTrend {
  term: string;
  term_norm: string;
  source: "kym" | "google_trends";
  sources: string[];
  origin_date: string | null;
  summary: string | null;
  url: string | null;
  regions: string[];
  kym_score: number | null;
  trends_score: number | null;
  velocity_score: number | null;
  trend_score_version: string;
}

const SOURCE_ORDER = ["kym", "google_trends"];

export function mergeTrends(
  kym: KymEntry[],
  rising: RisingQuery[],
  now: Date,
): { trends: NormalizedTrend[]; warnings: SourceWarning[] } {
  const warnings: SourceWarning[] = [];

  interface Acc {
    kym: KymEntry[];
    rising: RisingQuery[];
    firstQueryTerm?: string;
  }
  const groups = new Map<string, Acc>();
  const groupFor = (canonical: string): Acc => {
    let g = groups.get(canonical);
    if (!g) {
      g = { kym: [], rising: [] };
      groups.set(canonical, g);
    }
    return g;
  };

  for (const e of kym) {
    const canon = canonicalTerm(e.term);
    if (canon === "") {
      warnings.push({
        source: "kym",
        url: e.url,
        reason: "term canonicalizes to empty; skipped",
        item: e.term,
      });
      continue;
    }
    groupFor(canon).kym.push(e);
  }
  for (const q of rising) {
    const canon = canonicalTerm(q.term);
    if (canon === "") {
      warnings.push({
        source: "google_trends",
        url: "",
        reason: "query canonicalizes to empty; skipped",
        item: q.term,
      });
      continue;
    }
    const g = groupFor(canon);
    if (g.firstQueryTerm === undefined) g.firstQueryTerm = q.term;
    g.rising.push(q);
  }

  const trends: NormalizedTrend[] = [];
  for (const [termNorm, g] of groups) {
    const hasKym = g.kym.length > 0;
    const sources = SOURCE_ORDER.filter(
      (s) => (s === "kym" ? hasKym : g.rising.length > 0),
    );
    const originDates = g.kym
      .map((e) => e.originDate)
      .filter((d): d is string => d !== null)
      .sort();
    const kScores = g.kym
      .map((e) =>
        e.originDate === null
          ? null
          : kymRecencyScore(new Date(e.originDate), now),
      )
      .filter((s): s is number => s !== null);
    const regionScores = g.rising.map((q) => ({
      region: q.region,
      score: risingQueryScore({ risePct: q.risePct, breakout: q.breakout }),
    }));
    const T = trendsScore(regionScores);
    const K = kScores.length > 0 ? Math.max(...kScores) : null;
    const regions = [...new Set(g.rising.map((q) => q.region))].sort();
    trends.push({
      term: hasKym ? g.kym[0]!.term : (g.firstQueryTerm ?? termNorm),
      term_norm: termNorm,
      source: hasKym ? "kym" : "google_trends",
      sources,
      origin_date: originDates[0] ?? null,
      summary: g.kym.map((e) => e.summary).find((s) => s !== null) ?? null,
      url: g.kym[0]?.url ?? null,
      regions,
      kym_score: K,
      trends_score: T,
      velocity_score: trendVelocityScore({ T, K }),
      trend_score_version: SCORING.TREND_SCORE_VERSION,
    });
  }

  trends.sort((a, b) => {
    if (a.velocity_score === null && b.velocity_score === null) {
      return a.term_norm.localeCompare(b.term_norm);
    }
    if (a.velocity_score === null) return 1;
    if (b.velocity_score === null) return -1;
    if (b.velocity_score !== a.velocity_score) {
      return b.velocity_score - a.velocity_score;
    }
    return a.term_norm.localeCompare(b.term_norm);
  });
  return { trends, warnings };
}

