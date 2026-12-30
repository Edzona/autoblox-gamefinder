import { SCORING } from "../scoring/constants.js";

export interface Config {
  ingestBatchSize: number;
  ingestTimeoutMs: number;
  ingestContactUrl: string;
  discoverSeedPlaceIds: string[];
  discoverKeywords: string[];
  discoverMaxPages: number;
  risingMinCcu: number;
  risingMinMbv: number;
  risingMinCcuGrowth: number;
  snapshotBucketMinutes: number;
  serpapiKey?: string;
  geminiApiKey?: string;
  geminiModel: string;
  trendsRegions: string[];
  trendsSeedQueries: string[];
  trendMatchMinSimilarity: number;
  supabaseUrl?: string;
  supabaseServiceRoleKey?: string;
}

export type Env = Record<string, string | undefined>;

const DEFAULT_KEYWORDS = [
  "tycoon",
  "simulator",
  "rng",
  "tower",
  "+1",
  "steal",
  "brainrot",
];

function parseCsv(value: string | undefined): string[] {
  if (value === undefined || value.trim() === "") return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseIntEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function parseFloatEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function clampBatchSize(n: number): number {
  if (!Number.isFinite(n)) return 50;
  return Math.min(100, Math.max(50, Math.trunc(n)));
}

export function loadConfig(env: Env = process.env): Config {
  const cfg: Config = {
    ingestBatchSize: clampBatchSize(
      parseIntEnv(env.INGEST_BATCH_SIZE, 50),
    ),
    ingestTimeoutMs: parseIntEnv(env.INGEST_TIMEOUT_MS, 10_000),
    ingestContactUrl:
      env.INGEST_CONTACT_URL ??
      "https://github.com/Edzona/autoblox-gamefinder",
    discoverSeedPlaceIds: parseCsv(env.DISCOVER_SEED_PLACE_IDS),
    discoverKeywords:
      env.DISCOVER_KEYWORDS !== undefined
        ? parseCsv(env.DISCOVER_KEYWORDS)
        : DEFAULT_KEYWORDS,
    discoverMaxPages: Math.max(
      1,
      parseIntEnv(env.DISCOVER_MAX_PAGES, 1),
    ),
    risingMinCcu: parseIntEnv(env.RISING_MIN_CCU, 50),
    risingMinMbv: parseFloatEnv(env.RISING_MIN_MBV, 0.05),
    risingMinCcuGrowth: parseFloatEnv(env.RISING_MIN_CCU_GROWTH, 0.5),
    snapshotBucketMinutes: Math.max(
      1,
      parseIntEnv(env.SNAPSHOT_BUCKET_MINUTES, 60),
    ),
    geminiModel:
      env.GEMINI_MODEL !== undefined && env.GEMINI_MODEL !== ""
        ? env.GEMINI_MODEL
        : "gemini-2.5-flash",
    trendsRegions:
      env.TRENDS_REGIONS !== undefined
        ? parseCsv(env.TRENDS_REGIONS)
        : [...SCORING.TREND_REGIONS],
    trendsSeedQueries:
      env.TRENDS_SEED_QUERIES !== undefined
        ? parseCsv(env.TRENDS_SEED_QUERIES)
        : ["meme"],
    trendMatchMinSimilarity: Math.min(
      1,
      Math.max(
        0,
        parseFloatEnv(
          env.TREND_MATCH_MIN_SIMILARITY,
          SCORING.TREND_MATCH_SIM_THRESHOLD,
        ),
      ),
    ),
  };
  if (env.SERPAPI_KEY !== undefined && env.SERPAPI_KEY !== "") {
    cfg.serpapiKey = env.SERPAPI_KEY;
  }
  if (env.GEMINI_API_KEY !== undefined && env.GEMINI_API_KEY !== "") {
    cfg.geminiApiKey = env.GEMINI_API_KEY;
  }
  if (env.SUPABASE_URL !== undefined && env.SUPABASE_URL !== "") {
    cfg.supabaseUrl = env.SUPABASE_URL;
  }
  if (
    env.SUPABASE_SERVICE_ROLE_KEY !== undefined &&
    env.SUPABASE_SERVICE_ROLE_KEY !== ""
  ) {
    cfg.supabaseServiceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
  }
  return cfg;
}
