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

  it("reads supabase env only when present", () => {
    const c = loadConfig({
      SUPABASE_URL: "https://x.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "key",
    });
    expect(c.supabaseUrl).toBe("https://x.supabase.co");
    expect(c.supabaseServiceRoleKey).toBe("key");
  });
});
