import type { JobContext, JobResult } from "../roblox/discover.js";

export async function runMatch(ctx: JobContext): Promise<JobResult> {
  const { persister, config, logger } = ctx;
  const matched = await persister.matchTrendsToRoblox(
    config.trendMatchMinSimilarity,
  );
  logger.info({
    msg: "match_trends_to_roblox done",
    min_similarity: config.trendMatchMinSimilarity,
    matches: matched,
  });
  return { itemsFetched: matched, itemsWritten: matched, errors: 0 };
}
