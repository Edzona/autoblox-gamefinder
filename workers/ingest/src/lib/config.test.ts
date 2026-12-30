import { describe, expect, it } from "vitest";
import { clampBatchSize, loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("defaults", () => {
    const c = loadConfig({});
    expect(c.ingestBatchSize).toBe(50);
    expect(c.ingestTimeoutMs).toBe(10_000);
    expect(c.discoverMaxPages).toBe(1);
    expect(c.risingMinCcu).toBe(50);
    expect(c.snapshotBucketMinutes).toBe(60);
    expect(c.discoverKeywords).toContain("tycoon");
    expect(c.discoverSeedPlaceIds).toEqual([]);
    expect(c.supabaseUrl).toBeUndefined();
  });

  it("batch size clamps into [50,100]", () => {
    expect(loadConfig({ INGEST_BATCH_SIZE: "10" }).ingestBatchSize).toBe(50);
    expect(loadConfig({ INGEST_BATCH_SIZE: "500" }).ingestBatchSize).toBe(
      100,
    );
    expect(loadConfig({ INGEST_BATCH_SIZE: "75" }).ingestBatchSize).toBe(75);
    expect(clampBatchSize(0)).toBe(50);
  });

  it("parses csv envs", () => {
    const c = loadConfig({
      DISCOVER_SEED_PLACE_IDS: "1, 2 ,3",
      DISCOVER_KEYWORDS: "a,b",
    });
    expect(c.discoverSeedPlaceIds).toEqual(["1", "2", "3"]);
    expect(c.discoverKeywords).toEqual(["a", "b"]);
  });

  it("wave-2 defaults", () => {
    const c = loadConfig({});
    expect(c.serpapiKey).toBeUndefined();
    expect(c.geminiApiKey).toBeUndefined();
    expect(c.geminiModel).toBe("gemini-2.5-flash");
    expect(c.trendsRegions).toEqual(["US", "ID", "BR", "JP"]);
    expect(c.trendsSeedQueries).toEqual(["meme"]);
    expect(c.trendMatchMinSimilarity).toBe(0.3);
  });

  it("parses wave-2 envs", () => {
    const c = loadConfig({
      SERPAPI_KEY: "sk",
      GEMINI_API_KEY: "gk",
      GEMINI_MODEL: "gemini-pro",
      TRENDS_REGIONS: "us, de",
      TRENDS_SEED_QUERIES: "meme,brainrot",
      TREND_MATCH_MIN_SIMILARITY: "0.45",
    });
    expect(c.serpapiKey).toBe("sk");
    expect(c.geminiApiKey).toBe("gk");
    expect(c.geminiModel).toBe("gemini-pro");
    expect(c.trendsRegions).toEqual(["us", "de"]);
    expect(c.trendsSeedQueries).toEqual(["meme", "brainrot"]);
    expect(c.trendMatchMinSimilarity).toBe(0.45);
  });

  it("empty keys stay undefined; similarity clamps to [0,1]", () => {
    const c = loadConfig({
      SERPAPI_KEY: "",
      GEMINI_API_KEY: "",
      TREND_MATCH_MIN_SIMILARITY: "1.7",
    });
    expect(c.serpapiKey).toBeUndefined();
    expect(c.geminiApiKey).toBeUndefined();
    expect(c.trendMatchMinSimilarity).toBe(1);
    expect(
      loadConfig({ TREND_MATCH_MIN_SIMILARITY: "-0.2" })
        .trendMatchMinSimilarity,
    ).toBe(0);
    expect(
      loadConfig({ TREND_MATCH_MIN_SIMILARITY: "bogus" })
        .trendMatchMinSimilarity,
    ).toBe(0.3);
  });

  it("reads supabase env only when present", () => {
    const c = loadConfig({
      SUPABASE_URL: "https://x.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "key",
    });
    expect(c.supabaseUrl).toBe("https://x.supabase.co");
    expect(c.supabaseServiceRoleKey).toBe("key");
  });
});
