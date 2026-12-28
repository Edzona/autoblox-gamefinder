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
    const args = parseCliArgs(["--dry-run", "--job", "trends"]);
    expect(args.dryRun).toBe(true);
    expect(args.job).toBe("trends");
  });
});
