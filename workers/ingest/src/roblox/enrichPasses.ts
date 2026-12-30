import type { JobContext, JobResult } from "./discover.js";
import {
  gamePassesUrl,
  gamePassProductInfoUrl,
  isGamePassesResponse,
  isProductInfoResponse,
  type ApiGamePass,
} from "./endpoints.js";
import type { PassRow } from "./persist.js";
import { isMicroBreakout } from "../scoring/breakout.js";

const MAX_PAGES_PER_UNIVERSE = 20;

export function toPassRows(
  passes: ApiGamePass[],
  universeId: number,
  at: Date,
  resolvedPrices: Map<number, number | null>,
): PassRow[] {
  const now = at.toISOString();
  return passes.map((p) => ({
    game_pass_id: p.id,
    universe_id: universeId,
    product_id: p.productId ?? null,
    name: p.displayName ?? p.name ?? "",
    price: p.price ?? resolvedPrices.get(p.id) ?? null,
    is_for_sale: p.isForSale ?? false,
    pass_created_at: p.created ?? null,
    pass_updated_at: p.updated ?? null,
    last_seen_at: now,
    raw: p,
  }));
}

export async function runEnrichPasses(ctx: JobContext): Promise<JobResult> {
  const { args, config, client, persister, logger, now } = ctx;
  let errors = 0;
  let itemsFetched = 0;
  let itemsWritten = 0;

  let candidateIds: number[] = [];
  if (args.universeIds && args.universeIds.length > 0) {
    candidateIds = args.universeIds
      .map(Number)
      .filter((n) => Number.isFinite(n));
    if (args.dryRun) {
      logger.info({
        msg: "dry-run: treating provided ids as candidates",
        count: candidateIds.length,
      });
    }
  } else {
    const candidates = await persister.loadRisingCandidates(args.limit);
    const thresholds = {
      minCcu: config.risingMinCcu,
      minMbv: config.risingMinMbv,
      minCcuGrowth: config.risingMinCcuGrowth,
    };
    for (const c of candidates) {
      const r = isMicroBreakout(
        { ccuNow: c.ccuNow, mbv: c.mbv, ccuGrowth48h: c.ccuGrowth48h },
        thresholds,
      );
      if (r.rising) {
        candidateIds.push(c.universeId);
        logger.info({
          msg: "micro-breakout candidate",
          universe_id: c.universeId,
          reasons: r.reasons,
        });
      }
    }
  }
  if (args.limit) candidateIds = candidateIds.slice(0, args.limit);

  const resolvedPrices = new Map<number, number | null>();
  const enriched: number[] = [];

  for (const universeId of candidateIds) {
    let pageToken: string | undefined;
    let pages = 0;
    const allPasses: ApiGamePass[] = [];
    let failed = false;
    while (pages < MAX_PAGES_PER_UNIVERSE) {
      const res = await client.getJson(
        gamePassesUrl(universeId, pageToken),
        isGamePassesResponse,
      );
      if (!res.ok) {
        errors++;
        failed = true;
        logger.warn({
          msg: "game-passes page failed",
          universe_id: universeId,
          status: res.status,
        });
        break;
      }
      pages++;
      allPasses.push(...res.data.gamePasses);
      const next = res.data.nextPageToken;
      if (!next) break;
      pageToken = next;
    }
    if (failed) continue;
    itemsFetched += allPasses.length;

    // product-info fallback: only for for-sale passes missing price; cached per run
    for (const p of allPasses) {
      if (p.isForSale && (p.price === null || p.price === undefined)) {
        if (resolvedPrices.has(p.id)) continue;
        const info = await client.getJson(
          gamePassProductInfoUrl(p.id),
          isProductInfoResponse,
        );
        if (info.ok) {
          resolvedPrices.set(p.id, info.data.PriceInRobux ?? null);
        } else {
          resolvedPrices.set(p.id, null);
          logger.warn({
            msg: "product-info fallback failed",
            game_pass_id: p.id,
            status: info.status,
          });
        }
      }
    }

    const rows = toPassRows(allPasses, universeId, now(), resolvedPrices);
    itemsWritten += await persister.upsertPasses(rows);
    enriched.push(universeId);
  }

  if (enriched.length > 0) {
    await persister.markPassesEnriched(enriched, now());
  }

  return { itemsFetched, itemsWritten, errors };
}
