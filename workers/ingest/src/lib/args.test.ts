import { describe, expect, it } from "vitest";
import { parseCliArgs } from "./args.js";

describe("parseCliArgs", () => {
  it("defaults dryRun to false", () => {
    const args = parseCliArgs([]);
    expect(args.dryRun).toBe(false);
    expect(args.help).toBe(false);
    expect(args.job).toBeUndefined();
  });

  it("parses --dry-run", () => {
    const args = parseCliArgs(["--dry-run"]);
    expect(args.dryRun).toBe(true);
  });

  it("parses --job together with --dry-run", () => {
    const args = parseCliArgs(["--dry-run", "--job", "poll"]);
    expect(args.dryRun).toBe(true);
    expect(args.job).toBe("poll");
  });

  it("accepts --job=poll and --job poll forms", () => {
    expect(parseCliArgs(["--job=poll"]).job).toBe("poll");
    expect(parseCliArgs(["--job", "poll"]).job).toBe("poll");
  });

  it("accepts wave-2 jobs", () => {
    expect(parseCliArgs(["--job=trends"]).job).toBe("trends");
    expect(parseCliArgs(["--job=match"]).job).toBe("match");
    expect(parseCliArgs(["--job=ip-risk"]).job).toBe("ip-risk");
  });

  it("rejects an invalid job", () => {
    expect(() => parseCliArgs(["--job", "bogus"])).toThrow(/invalid --job/);
    expect(() => parseCliArgs(["--job=bogus"])).toThrow(/invalid --job/);
  });

  it("parses --limit as positive integer", () => {
    expect(parseCliArgs(["--limit", "5"]).limit).toBe(5);
    expect(() => parseCliArgs(["--limit", "0"])).toThrow(/invalid --limit/);
    expect(() => parseCliArgs(["--limit", "abc"])).toThrow(/invalid --limit/);
  });

  it("parses comma lists", () => {
    const args = parseCliArgs([
      "--place-ids=1,2,3",
      "--keywords=tycoon, brainrot",
      "--universe-ids=101, 102",
    ]);
    expect(args.placeIds).toEqual(["1", "2", "3"]);
    expect(args.keywords).toEqual(["tycoon", "brainrot"]);
    expect(args.universeIds).toEqual(["101", "102"]);
  });

  it("parses --fixture", () => {
    expect(parseCliArgs(["--fixture=test/fixtures/poll.json"]).fixture).toBe(
      "test/fixtures/poll.json",
    );
  });
});
