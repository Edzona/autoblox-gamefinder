import type { Logger } from "../lib/logger.js";
import type { Config } from "../lib/config.js";
import type { CliArgs } from "../lib/args.js";
import type { HttpClient } from "./client.js";
import { chunk } from "./client.js";
import {
  gamesUrl,
  isErrorResponse,
  isGamesResponse,
  isOmniSearchResponse,
  isPlaceUniverseResponse,
  omniSearchUrl,
  placeToUniverseUrl,
  type ApiGame,
} from "./endpoints.js";
import { normalizeTitle, titleTokens } from "../scoring/normalize.js";
import type { GameRow, Persister } from "./persist.js";

export interface JobContext {
  args: CliArgs;
  config: Config;
  client: HttpClient;
  persister: Persister;
  logger: Logger;
  now: () => Date;
}

export interface JobResult {
  itemsFetched: number;
  itemsWritten: number;
  errors: number;
  warnings?: number;
}

export function toGameRows(
  apiGames: ApiGame[],
  opts: {
    discoveredVia: string;
    keyword?: string | null;
    at: Date;
    withDiscovery?: boolean;
  },
): GameRow[] {
  const now = opts.at.toISOString();
  const withDiscovery = opts.withDiscovery !== false;
  return apiGames.map((g) => ({
    universe_id: g.id,
    root_place_id: g.rootPlaceId,
    name: g.name,
    name_norm: normalizeTitle(g.name),
    name_tokens: titleTokens(g.name),
    creator_id: g.creator?.id ?? null,
    creator_type:
      g.creator?.type === "User" || g.creator?.type === "Group"
        ? g.creator.type
        : null,
    genre: g.genre ?? null,
    roblox_created_at: g.created ?? null,
    roblox_updated_at: g.updated ?? null,
    ...(withDiscovery
      ? {
          discovered_via: opts.discoveredVia,
          discovery_keyword: opts.keyword ?? null,
        }
      : {}),
    last_seen_at: now,
  }));
}

// Fetches /v1/games metadata for ids in batches; on the verified 400
// "Too many universe IDs" (code 9) at batch>50 falls back to batches of 50.
export async function fetchGamesMetadata(
  client: HttpClient,
  logger: Logger,
  universeIds: number[],
  batchSize: number,
): Promise<{ games: ApiGame[]; errors: number }> {
  const games: ApiGame[] = [];
  let errors = 0;
  let size = batchSize;
  const batches = chunk(universeIds, size);
  for (let i = 0; i < batches.length; i++) {
    let batch = batches[i]!;
    let res = await client.getJson(gamesUrl(batch), isGamesResponse, {
      batchSize: batch.length,
    });
    if (
      !res.ok &&
      res.status === 400 &&
      isErrorResponse(res.body) &&
      res.body.errors.some((e) => e.code === 9) &&
      batch.length > 50
    ) {
      logger.warn({
        msg: "universeIds batch rejected (code 9); falling back to batches of 50",
      });
      size = 50;
      // re-slice the remaining ids into batches of 50
      const remaining = batches.slice(i).flat();
      batches.splice(i, batches.length - i, ...chunk(remaining, size));
      batch = batches[i]!;
      res = await client.getJson(gamesUrl(batch), isGamesResponse, {
        batchSize: batch.length,
      });
    }
    if (!res.ok) {
      errors++;
      logger.warn({
        msg: "games metadata batch failed; skipping batch",
        status: res.status,
        batch_size: batch.length,
      });
      continue;
    }
    games.push(...res.data.data);
  }
  return { games, errors };
}

export async function runDiscover(ctx: JobContext): Promise<JobResult> {
  const { args, config, client, persister, logger, now } = ctx;
  const placeIds = args.placeIds ?? config.discoverSeedPlaceIds;
  const keywords = args.keywords ?? config.discoverKeywords;
  const sessionId = crypto.randomUUID();
  const universeVia = new Map<
    number,
    { via: string; keyword: string | null }
  >();
  let errors = 0;
  let itemsFetched = 0;

  for (const placeId of placeIds) {
    const res = await client.getJson(
      placeToUniverseUrl(placeId),
      isPlaceUniverseResponse,
    );
    if (!res.ok) {
      errors++;
      logger.warn({ msg: "place→universe lookup failed", placeId, status: res.status });
      continue;
    }
    universeVia.set(res.data.universeId, {
      via: "seed_place",
      keyword: null,
    });
    itemsFetched++;
  }

  const maxPages = Math.min(
    config.discoverMaxPages,
    args.limit ?? config.discoverMaxPages,
  );
  for (const kw of keywords) {
    let pageToken: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const res = await client.getJson(
        omniSearchUrl(kw, sessionId, pageToken),
        isOmniSearchResponse,
      );
      if (!res.ok) {
        errors++;
        logger.warn({ msg: "omni-search page failed", keyword: kw, status: res.status });
        break;
      }
      for (const group of res.data.searchResults) {
        if (group.contentGroupType !== "Game") continue;
        for (const c of group.contents) {
          if (c.contentType !== "Game" || typeof c.universeId !== "number") {
            continue;
          }
          if (!universeVia.has(c.universeId)) {
            universeVia.set(c.universeId, {
              via: "keyword_search",
              keyword: kw,
            });
            itemsFetched++;
          }
        }
      }
      pageToken = res.data.nextPageToken ?? undefined;
      if (!pageToken) break;
    }
  }

  const ids = [...universeVia.keys()];
  if (ids.length === 0) {
    logger.info({ msg: "discover: no universe ids resolved" });
    return { itemsFetched, itemsWritten: 0, errors };
  }

  const { games, errors: metaErrors } = await fetchGamesMetadata(
    client,
    logger,
    ids,
    config.ingestBatchSize,
  );
  errors += metaErrors;

  const rows = games.flatMap((g) => {
    const meta = universeVia.get(g.id) ?? { via: "manual", keyword: null };
    return toGameRows([g], {
      discoveredVia: meta.via,
      keyword: meta.keyword,
      at: now(),
    });
  });

  const written = await persister.upsertGames(rows);
  return { itemsFetched, itemsWritten: written, errors };
}
