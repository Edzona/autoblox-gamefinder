import type { JobContext, JobResult } from "../roblox/discover.js";
import { createIpRiskClassifier, type IpRiskItem } from "./ipRisk.js";
import { canonicalTerm } from "../trends/normalize.js";
import type { IpRiskUpdate } from "../roblox/persist.js";

// Re-classifies stored trends whose ip_risk is missing or rules-only, and —
// with --keywords — classifies ad-hoc terms (logged, never persisted).
export async function runIpRisk(ctx: JobContext): Promise<JobResult> {
  const { args, persister, logger, now } = ctx;
  let errors = 0;
  let itemsFetched = 0;

  const stored = await persister.loadTrendsNeedingIpRisk(args.limit ?? 100);
  const dbItems: (IpRiskItem & { id: number })[] = stored.map((r) => ({
    id: r.id,
    term: r.term,
    term_norm: r.term_norm,
    summary: r.summary,
  }));
  const adhoc: IpRiskItem[] = (args.keywords ?? []).map((k) => ({
    term: k,
    term_norm: canonicalTerm(k) || k.trim().toLowerCase(),
  }));

  const classify = createIpRiskClassifier(ctx);
  const all = [...dbItems, ...adhoc];
  itemsFetched = all.length;
  if (all.length === 0) {
    logger.info({ msg: "ip-risk: nothing to classify" });
    return { itemsFetched: 0, itemsWritten: 0, errors: 0 };
  }

  const results = await classify(all);
  const at = now().toISOString();
  const updates: IpRiskUpdate[] = [];
  for (const item of dbItems) {
    const r = results.get(item.term_norm);
    if (!r) {
      errors++;
      logger.error({
        msg: "ip-risk classifier returned no result",
        term_norm: item.term_norm,
      });
      continue;
    }
    logger.info({
      msg: "ip-risk classified",
      term: item.term,
      term_norm: item.term_norm,
      ip_risk_flag: r.flag,
      ip_risk_source: r.source,
      ip_risk_reason: r.reason,
    });
    updates.push({
      id: item.id,
      ip_risk_flag: r.flag,
      ip_risk_source: r.source,
      ip_risk_reason: r.reason,
      ip_risk_classified_at: at,
    });
  }
  for (const item of adhoc) {
    const r = results.get(item.term_norm);
    if (!r) continue;
    logger.info({
      msg: "ip-risk classified (ad-hoc, not persisted)",
      term: item.term,
      term_norm: item.term_norm,
      ip_risk_flag: r.flag,
      ip_risk_source: r.source,
      ip_risk_reason: r.reason,
    });
  }

  const written = await persister.updateIpRisk(updates);
  return { itemsFetched, itemsWritten: written, errors };
}
