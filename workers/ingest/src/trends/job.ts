import type { JobContext, JobResult } from "../roblox/discover.js";
import { fetchKymEntries, type KymEntry } from "./kym.js";
import { fetchGoogleTrends } from "./googleTrends.js";
import { mergeTrends } from "./normalize.js";
import { createIpRiskClassifier, type IpRiskResult } from "../enrichment/ipRisk.js";
import type { MediaTrendRow } from "../roblox/persist.js";
import type { SourceWarning } from "./errors.js";

function logWarnings(ctx: JobContext, warnings: SourceWarning[]): void {
  for (const w of warnings) {
    ctx.logger.warn({
      msg: "trend source warning",
      source: w.source,
      url: w.url,
      reason: w.reason,
      item: w.item,
    });
  }
}

export async function runTrends(ctx: JobContext): Promise<JobResult> {
  const { args, persister, logger, now } = ctx;
  let errors = 0;
  let warnings = 0;

  let kymEntries: KymEntry[] = [];
  try {
    const kym = await fetchKymEntries(ctx);
    kymEntries = kym.entries;
    warnings += kym.warnings.length;
    logWarnings(ctx, kym.warnings);
  } catch (e) {
    // fatal source failure — in live mode this exits non-zero via `errors`
    errors++;
    logger.error({
      msg: "kym source failed",
      source: "kym",
      error: e instanceof Error ? e.message : String(e),
    });
  }

  const gt = await fetchGoogleTrends(ctx);
  warnings += gt.warnings.length;
  logWarnings(ctx, gt.warnings);

  const itemsFetched = kymEntries.length + gt.queries.length;
  const merged = mergeTrends(kymEntries, gt.queries, now());
  warnings += merged.warnings.length;
  logWarnings(ctx, merged.warnings);

  let trends = merged.trends;
  if (args.limit !== undefined) trends = trends.slice(0, args.limit);
  if (trends.length === 0) {
    logger.info({ msg: "trends: nothing to write" });
    return { itemsFetched, itemsWritten: 0, errors, warnings };
  }

  // Preserve stored gemini classifications; only classify the rest.
  const stored = await persister.loadIpRiskByTermNorm(
    trends.map((t) => t.term_norm),
  );
  const needClassify = trends.filter(
    (t) => stored.get(t.term_norm)?.source !== "gemini",
  );
  const classify = createIpRiskClassifier(ctx);
  const fresh = await classify(
    needClassify.map((t) => ({
      term_norm: t.term_norm,
      term: t.term,
      summary: t.summary,
    })),
  );
  const riskFor = (termNorm: string): IpRiskResult | null =>
    fresh.get(termNorm) ??
    (() => {
      const s = stored.get(termNorm);
      return s === null || s === undefined
        ? null
        : { flag: s.flag as IpRiskResult["flag"], source: "gemini", reason: s.reason };
    })();

  const at = now().toISOString();
  const rows: MediaTrendRow[] = trends.map((t) => {
    const risk = riskFor(t.term_norm);
    const row = {
      term: t.term,
      term_norm: t.term_norm,
      source: t.source,
      sources: t.sources,
      origin_date: t.origin_date,
      summary: t.summary,
      url: t.url,
      regions: t.regions,
      kym_score: t.kym_score,
      trends_score: t.trends_score,
      velocity_score: t.velocity_score,
      trend_score_version: t.trend_score_version,
      velocity_computed_at: at,
      last_seen_at: at,
      ip_risk_flag: risk?.flag ?? null,
      ip_risk_source: risk?.source ?? null,
      ip_risk_reason: risk?.reason ?? null,
      ip_risk_classified_at: risk === null ? null : at,
    };
    logger.info({
      msg: "trend normalized",
      term: row.term,
      term_norm: row.term_norm,
      sources: row.sources,
      regions: row.regions,
      origin_date: row.origin_date,
      kym_score: row.kym_score,
      trends_score: row.trends_score,
      velocity_score: row.velocity_score,
      trend_score_version: row.trend_score_version,
      ip_risk_flag: row.ip_risk_flag,
      ip_risk_source: row.ip_risk_source,
      ip_risk_reason: row.ip_risk_reason,
    });
    return row;
  });

  const written = await persister.upsertMediaTrends(rows);
  return { itemsFetched, itemsWritten: written, errors, warnings };
}
