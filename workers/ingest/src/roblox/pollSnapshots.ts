import type { Logger } from "../lib/logger.js";
import type { JobContext, JobResult } from "./discover.js";
import { fetchGamesMetadata } from "./discover.js";
import { chunk } from "./client.js";
import {
  gameVotesUrl,
  isVotesResponse,
  type ApiGame,
  type ApiVotes,
} from "./endpoints.js";
import type { SnapshotRow } from "./persist.js";
import { toGameRows } from "./discover.js";

export function bucketTimestamp(date: Date, bucketMinutes: number): Date {
  const ms = bucketMinutes * 60_000;
  return new Date(Math.floor(date.getTime() / ms) * ms);
}

export function toSnapshotRecords(
  games: ApiGame[],
  votes: ApiVotes[],
  capturedAt: Date,
): SnapshotRow[] {
  const votesById = new Map(votes.map((v) => [v.id, v]));
  const captured = capturedAt.toISOString();
  return games.map((g) => {
    const v = votesById.get(g.id);
    return {
      universe_id: g.id,
      captured_at: captured,
      playing: g.playing ?? null,
      visits: g.visits ?? null,
      favorited_count: g.favoritedCount ?? null,
      up_votes: v?.upVotes ?? null,
      down_votes: v?.downVotes ?? null,
      roblox_created_at: g.created ?? null,
      roblox_updated_at: g.updated ?? null,
      raw: g,
    };
  });
}

export async function runPoll(ctx: JobContext): Promise<JobResult> {
  const { args, config, client, persister, logger, now } = ctx;

  let universeIds: number[] = [];
  if (args.universeIds && args.universeIds.length > 0) {
    universeIds = args.universeIds.map(Number).filter((n) => Number.isFinite(n));
  } else {
    universeIds = await persister.loadTrackedUniverseIds(args.limit);
  }
  universeIds = [...new Set(universeIds)];
  if (args.limit) universeIds = universeIds.slice(0, args.limit);

  if (universeIds.length === 0) {
    logger.info({ msg: "poll: no universe ids to poll" });
    return { itemsFetched: 0, itemsWritten: 0, errors: 0 };
  }

  const capturedAt = bucketTimestamp(now(), config.snapshotBucketMinutes);
  const batches = chunk(universeIds, config.ingestBatchSize);
  let itemsFetched = 0;
  let itemsWritten = 0;
  let errors = 0;

  const allGames: ApiGame[] = [];
  const allRows: SnapshotRow[] = [];

  for (const batch of batches) {
    const gamesRes = await fetchGamesMetadata(
      client,
      logger,
      batch,
      batch.length,
    );
    errors += gamesRes.errors;

    const votesRes = await client.getJson(
      gameVotesUrl(batch),
      isVotesResponse,
      { batchSize: batch.length },
    );
    if (!votesRes.ok) {
      errors++;
      logger.warn({
        msg: "votes batch failed; snapshots will carry null votes",
        status: votesRes.status,
        batch_size: batch.length,
      });
    }
    const votes = votesRes.ok ? votesRes.data.data : [];

    const records = toSnapshotRecords(gamesRes.games, votes, capturedAt);
    allGames.push(...gamesRes.games);
    allRows.push(...records);
    itemsFetched += records.length;
  }

  if (allRows.length > 0) {
    itemsWritten += await persister.upsertSnapshots(allRows);
    // refresh game metadata alongside snapshots
    const gameRows = toGameRows(allGames, {
      discoveredVia: "manual",
      keyword: null,
      at: now(),
      withDiscovery: false,
    });
    await persister.upsertGames(gameRows);
  }

  return { itemsFetched, itemsWritten, errors };
}
