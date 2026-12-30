import { describe, expect, it } from "vitest";
import { canonicalTerm, mergeTrends } from "./normalize.js";
import type { KymEntry } from "./kym.js";
import type { RisingQuery } from "./googleTrends.js";

describe("canonicalTerm", () => {
  it("strips leading/trailing noise tokens", () => {
    expect(canonicalTerm("six seven meme")).toBe("six seven");
    expect(canonicalTerm("meme six seven")).toBe("six seven");
    expect(canonicalTerm("trending six seven explained")).toBe("six seven");
    expect(canonicalTerm("Memes Memes Six Seven Tiktok")).toBe("six seven");
  });
  it("normalizes NFKC + emoji", () => {
    expect(canonicalTerm("Ｓｉｘ Ｓｅｖｅｎ 🔥")).toBe("six seven");
  });
  it("never returns empty when the input normalized", () => {
    expect(canonicalTerm("meme trending")).toBe("meme trending");
    expect(canonicalTerm("memes")).toBe("memes");
  });
  it("empty/emoji-only → empty", () => {
    expect(canonicalTerm("")).toBe("");
    expect(canonicalTerm("🔥🔥")).toBe("");
  });
});

const NOW = new Date("2026-12-30T00:00:00Z");
const kym = (term: string, iso: string | null = "2026-12-29T14:12:00.000Z"): KymEntry => ({
  term,
  originDate: iso,
  summary: null,
  url: `https://knowyourmeme.com/memes/${term}`,
});
const rq = (term: string, region: string, risePct: number | null, breakout = false): RisingQuery => ({
  term,
  region,
  risePct,
  breakout,
});

describe("mergeTrends", () => {
  it("merges a KYM entry and rising queries into one row", () => {
    const { trends, warnings } = mergeTrends(
      [kym("Six Seven")],
      [rq("six seven meme", "US", 1250), rq("six seven trend", "BR", 40)],
      NOW,
    );
    expect(warnings).toEqual([]);
    expect(trends).toHaveLength(1);
    const t = trends[0]!;
    expect(t.term).toBe("Six Seven");
    expect(t.term_norm).toBe("six seven");
    expect(t.source).toBe("kym");
    expect(t.sources).toEqual(["kym", "google_trends"]);
    expect(t.regions).toEqual(["BR", "US"]);
    expect(t.origin_date).toBe("2026-12-29T14:12:00.000Z");
    const ageDays =
      (NOW.getTime() - new Date("2026-12-29T14:12:00.000Z").getTime()) /
      86_400_000;
    expect(t.kym_score).toBeCloseTo(100 * Math.exp(-ageDays / 7), 9);
    expect(t.trends_score).not.toBeNull();
    expect(t.velocity_score).not.toBeNull();
    expect(t.trend_score_version).toBe("tv1");
  });

  it("uses breadth across regions in velocity", () => {
    const one = mergeTrends(
      [],
      [rq("cat dance", "US", 80)],
      NOW,
    ).trends[0]!;
    const four = mergeTrends(
      [],
      [
        rq("cat dance", "US", 80),
        rq("cat dance", "ID", 80),
        rq("cat dance", "BR", 80),
        rq("cat dance", "JP", 80),
      ],
      NOW,
    ).trends[0]!;
    expect(four.velocity_score!).toBeGreaterThan(one.velocity_score!);
  });

  it("duplicate KYM entries merge; earliest origin_date wins", () => {
    const { trends } = mergeTrends(
      [kym("Cat Dance", "2026-12-22T00:00:00.000Z"), kym("cat dance", "2026-12-28T00:00:00.000Z")],
      [],
      NOW,
    );
    expect(trends).toHaveLength(1);
    expect(trends[0]!.origin_date).toBe("2026-12-22T00:00:00.000Z");
    expect(trends[0]!.sources).toEqual(["kym"]);
  });

  it("google-only trend gets source google_trends", () => {
    const { trends } = mergeTrends([], [rq("brainrot", "US", null, true)], NOW);
    expect(trends[0]!.source).toBe("google_trends");
    expect(trends[0]!.trends_score).toBeCloseTo(100 * (0.75 + 0.25 / 4), 9);
  });

  it("empty canonical terms produce warnings, not rows", () => {
    const { trends, warnings } = mergeTrends(
      [kym("🔥🔥")],
      [rq("🔥", "US", 10)],
      NOW,
    );
    expect(trends).toEqual([]);
    expect(warnings).toHaveLength(2);
  });

  it("sorts by velocity desc, nulls last", () => {
    const { trends } = mergeTrends(
      [],
      [
        rq("slow thing", "US", 1),
        rq("hot thing", "US", null, true),
        rq("no score", "US", -5),
      ],
      NOW,
    );
    expect(trends[0]!.term_norm).toBe("hot thing");
    expect(trends[trends.length - 1]!.term_norm).toBe("no score");
    expect(trends[trends.length - 1]!.velocity_score).toBeNull();
  });
});
