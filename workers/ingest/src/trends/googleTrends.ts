import type { JobContext } from "../roblox/discover.js";
import type { SourceWarning } from "./errors.js";

const SERPAPI_URL = "https://serpapi.com/search.json";

export interface RisingQuery {
  term: string;
  region: string;
  risePct: number | null;
  breakout: boolean;
}

interface SerpApiItem {
  query?: unknown;
  value?: unknown;
  extracted_value?: unknown;
}

function isBody(v: unknown): v is { related_queries?: { rising?: unknown } } {
  return typeof v === "object" && v !== null;
}

// SerpAPI google_trends RELATED_QUERIES shape (docs verified 2026-12-30):
// related_queries.rising[] = {query, value ("+4,500%" | "Breakout"),
// extracted_value (numeric pct), link}. One query per search.
export function parseRisingQueries(
  body: unknown,
  region: string,
  url: string,
): { queries: RisingQuery[]; warnings: SourceWarning[] } {
  const warn = (reason: string, item?: unknown): SourceWarning => ({
    source: "google_trends",
    url,
    reason,
    item,
  });
  const warnings: SourceWarning[] = [];
  const queries: RisingQuery[] = [];

  if (!isBody(body)) {
    warnings.push(warn("response is not an object"));
    return { queries, warnings };
  }
  const b = body as Record<string, unknown>;
  if (typeof b.error === "string") {
    warnings.push(warn(`serpapi error: ${b.error}`));
    return { queries, warnings };
  }
  const rq = b.related_queries;
  const rising =
    typeof rq === "object" && rq !== null
      ? (rq as Record<string, unknown>).rising
      : undefined;
  if (!Array.isArray(rising)) {
    warnings.push(warn("related_queries.rising missing or not an array"));
    return { queries, warnings };
  }

  for (const raw of rising) {
    if (typeof raw !== "object" || raw === null) {
      warnings.push(warn("rising item is not an object", raw));
      continue;
    }
    const item = raw as SerpApiItem;
    if (typeof item.query !== "string" || item.query.trim() === "") {
      warnings.push(warn("rising item missing query", raw));
      continue;
    }
    const valueStr = typeof item.value === "string" ? item.value : "";
    const breakout = /breakout/i.test(valueStr);
    const pct =
      typeof item.extracted_value === "number" &&
      Number.isFinite(item.extracted_value)
        ? item.extracted_value
        : null;
    if (!breakout && pct === null) {
      warnings.push(warn("rising item missing extracted_value", raw));
      continue;
    }
    queries.push({
      term: item.query.trim(),
      region,
      risePct: breakout ? null : pct,
      breakout,
    });
  }
  return { queries, warnings };
}

function serpApiUrl(query: string, region: string, apiKey: string): string {
  const u = new URL(SERPAPI_URL);
  u.searchParams.set("engine", "google_trends");
  u.searchParams.set("data_type", "RELATED_QUERIES");
  u.searchParams.set("q", query);
  u.searchParams.set("geo", region);
  u.searchParams.set("date", "now 7-d");
  u.searchParams.set("api_key", apiKey);
  return u.toString();
}

// The URL used in warnings/logs must never carry the api_key.
function redactKey(url: string): string {
  const u = new URL(url);
  u.searchParams.delete("api_key");
  return u.toString();
}

export async function fetchGoogleTrends(
  ctx: JobContext,
): Promise<{ queries: RisingQuery[]; warnings: SourceWarning[] }> {
  const { client, config, args, logger } = ctx;
  const regions = config.trendsRegions;
  const queries = config.trendsSeedQueries;

  if (!config.serpapiKey) {
    logger.warn({
      msg: "google_trends skipped: SERPAPI_KEY not set",
      source: "google_trends",
    });
    return { queries: [], warnings: [] };
  }
  if (args.dryRun) {
    logger.info({
      msg: "dry-run: would call serpapi google_trends",
      regions,
      queries,
      calls: regions.length * queries.length,
    });
    return { queries: [], warnings: [] };
  }

  const out: RisingQuery[] = [];
  const warnings: SourceWarning[] = [];
  for (const region of regions) {
    for (const q of queries) {
      const url = serpApiUrl(q, region, config.serpapiKey);
      const res = await client.getJson(url, isBody);
      const safeUrl = redactKey(url);
      if (!res.ok) {
        warnings.push({
          source: "google_trends",
          url: safeUrl,
          reason: `request failed (status ${res.status ?? "network"})`,
        });
        continue;
      }
      const parsed = parseRisingQueries(res.data, region, safeUrl);
      out.push(...parsed.queries);
      warnings.push(...parsed.warnings);
    }
  }
  return { queries: out, warnings };
}
