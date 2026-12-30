import { describe, expect, it } from "vitest";
import {
  ccuGrowth48h,
  countKeywordClones,
  externalVelocity,
  gapScore,
  microBreakoutVelocity,
  visitEfficiency,
} from "./metrics.js";

const H = 3_600_000;
const t = (h: number) => new Date(1_000_000_000_000 + h * H);

describe("microBreakoutVelocity", () => {
  it("0 visits both snapshots → 0", () => {
    expect(
      microBreakoutVelocity(
        { visits: 0, capturedAt: t(0) },
        { visits: 0, capturedAt: t(24) },
      ),
    ).toBe(0);
  });

  it("null visits → null", () => {
    expect(
      microBreakoutVelocity(
        { visits: null, capturedAt: t(0) },
        { visits: 5, capturedAt: t(24) },
      ),
    ).toBeNull();
    expect(
      microBreakoutVelocity(
        { visits: 5, capturedAt: t(0) },
        { visits: null, capturedAt: t(24) },
      ),
    ).toBeNull();
  });

  it("negative delta clamps to 0", () => {
    expect(
      microBreakoutVelocity(
        { visits: 5000, capturedAt: t(0) },
        { visits: 4000, capturedAt: t(24) },
      ),
    ).toBe(0);
  });

  it("delta below 6h → null", () => {
    expect(
      microBreakoutVelocity(
        { visits: 1000, capturedAt: t(0) },
        { visits: 2000, capturedAt: t(5) },
      ),
    ).toBeNull();
  });

  it("dt = 0 → null", () => {
    expect(
      microBreakoutVelocity(
        { visits: 1, capturedAt: t(0) },
        { visits: 2, capturedAt: t(0) },
      ),
    ).toBeNull();
  });

  it("tiny game uses VISIT_FLOOR", () => {
    // prev visits 100 (< 1000 floor): +240 visits in 24h → 240/1000 = 0.24
    expect(
      microBreakoutVelocity(
        { visits: 100, capturedAt: t(0) },
        { visits: 340, capturedAt: t(24) },
      ),
    ).toBeCloseTo(0.24, 9);
  });

  it("hand-computed normal case", () => {
    // +48000 visits over 48h, prev 100k → rate 1000/h *24 /100000 = 0.24
    expect(
      microBreakoutVelocity(
        { visits: 100_000, capturedAt: t(0) },
        { visits: 148_000, capturedAt: t(48) },
      ),
    ).toBeCloseTo(0.24, 9);
  });
});

describe("visitEfficiency", () => {
  it("0 visits → null", () => {
    expect(
      visitEfficiency({
        visits: 0,
        favoritedCount: 10,
        upVotes: 5,
        downVotes: 5,
      }),
    ).toBeNull();
  });

  it("null visits → null", () => {
    expect(
      visitEfficiency({
        visits: null,
        favoritedCount: 10,
        upVotes: 5,
        downVotes: 5,
      }),
    ).toBeNull();
  });

  it("null votes → approval 0.5", () => {
    // approval = 10/20 = 0.5; favPer1k = 100/1000*1000 = 100 → VE = 50
    expect(
      visitEfficiency({
        visits: 1000,
        favoritedCount: 100,
        upVotes: null,
        downVotes: null,
      }),
    ).toBeCloseTo(50, 9);
  });

  it("null favorites → null", () => {
    expect(
      visitEfficiency({
        visits: 1000,
        favoritedCount: null,
        upVotes: 5,
        downVotes: 5,
      }),
    ).toBeNull();
  });

  it("large-number sanity", () => {
    const ve = visitEfficiency({
      visits: 1_000_000_000,
      favoritedCount: 50_000_000,
      upVotes: 9_000_000,
      downVotes: 1_000_000,
    });
    expect(ve).not.toBeNull();
    expect(Number.isFinite(ve!)).toBe(true);
    // approval = 9000010/10000020 ≈ 0.9; favPer1k = 50 → VE ≈ 45
    expect(ve!).toBeCloseTo(44.9999, 3);
  });
});

describe("ccuGrowth48h", () => {
  it("computes growth with CCU_FLOOR", () => {
    // base playing 5 → floor 10; curr 15 → (15-5)/10 = 1.0
    expect(
      ccuGrowth48h(
        { playing: 5, capturedAt: t(0) },
        { playing: 15, capturedAt: t(50) },
      ),
    ).toBeCloseTo(1.0, 9);
  });

  it("missing base → null", () => {
    expect(
      ccuGrowth48h(null, { playing: 15, capturedAt: t(50) }),
    ).toBeNull();
  });

  it("negative growth allowed", () => {
    expect(
      ccuGrowth48h(
        { playing: 100, capturedAt: t(0) },
        { playing: 50, capturedAt: t(48) },
      ),
    ).toBeCloseTo(-0.5, 9);
  });

  it("gap outside [48h,72h] → null", () => {
    expect(
      ccuGrowth48h(
        { playing: 100, capturedAt: t(0) },
        { playing: 150, capturedAt: t(40) },
      ),
    ).toBeNull();
    expect(
      ccuGrowth48h(
        { playing: 100, capturedAt: t(0) },
        { playing: 150, capturedAt: t(80) },
      ),
    ).toBeNull();
  });

  it("invalid playing → null", () => {
    expect(
      ccuGrowth48h(
        { playing: null, capturedAt: t(0) },
        { playing: 150, capturedAt: t(50) },
      ),
    ).toBeNull();
  });
});

describe("externalVelocity", () => {
  it("only trends", () => {
    // meanRecent=60, meanPrior=30 → momentum = (60/30)/3 = 2/3; T = 40
    expect(
      externalVelocity({ trendsRecent7d: [60], trendsPrior7d: [30] }),
    ).toBeCloseTo(40, 9);
  });

  it("only kym", () => {
    expect(externalVelocity({ kymScore: 42 })).toBeCloseTo(42, 9);
  });

  it("both missing → null", () => {
    expect(externalVelocity({})).toBeNull();
    expect(
      externalVelocity({ trendsRecent7d: [], trendsPrior7d: [] }),
    ).toBeNull();
  });

  it("prior mean 0 uses floor of 1", () => {
    // meanRecent=30, prior=0 → momentum = min(30/1,3)/3 = 1 → T=30
    expect(
      externalVelocity({ trendsRecent7d: [30], trendsPrior7d: [0] }),
    ).toBeCloseTo(30, 9);
  });

  it("clamps above 100", () => {
    expect(
      externalVelocity({ trendsRecent7d: [100], trendsPrior7d: [1], kymScore: 100 }),
    ).toBeLessThanOrEqual(100);
    expect(externalVelocity({ kymScore: 500 })).toBe(100);
  });
});

describe("gapScore reference table", () => {
  const cases: [number | null, number | null, number | null][] = [
    [80, 0, 80],
    [80, 9, 40],
    [80, 99, 26.666666666666668],
    [80, 999, 20],
    [0, 50, 0],
    [null, 5, null],
    [50, null, null],
    [50, -1, null],
  ];
  for (const [v, s, expected] of cases) {
    it(`gap(${v}, ${s}) = ${expected}`, () => {
      const got = gapScore(v, s);
      if (expected === null) expect(got).toBeNull();
      else expect(got!).toBeCloseTo(expected, 9);
    });
  }

  it("NaN / Infinity → null", () => {
    expect(gapScore(NaN, 5)).toBeNull();
    expect(gapScore(50, NaN)).toBeNull();
    expect(gapScore(Infinity, 5)).toBeNull();
    expect(gapScore(50, Infinity)).toBeNull();
  });
});

describe("countKeywordClones", () => {
  const asOf = new Date("2026-12-28T00:00:00Z");
  const daysAgo = (d: number) =>
    new Date(asOf.getTime() - d * 86_400_000);

  it("empty keyword tokens → null ('+1' has no tokens)", () => {
    expect(
      countKeywordClones("+1", [], asOf),
    ).toBeNull();
  });

  it("game created 15 days ago excluded", () => {
    expect(
      countKeywordClones("tower", [
        { universeId: 1, name: "Tower Rush", createdAt: daysAgo(15) },
      ], asOf),
    ).toBe(0);
  });

  it("game created exactly 14 days ago included", () => {
    expect(
      countKeywordClones("tower", [
        { universeId: 1, name: "Tower Rush", createdAt: daysAgo(14) },
      ], asOf),
    ).toBe(1);
  });

  it("duplicate universe counted once", () => {
    expect(
      countKeywordClones("tower", [
        { universeId: 1, name: "Tower Rush", createdAt: daysAgo(1) },
        { universeId: 1, name: "Tower Rush", createdAt: daysAgo(2) },
      ], asOf),
    ).toBe(1);
  });

  it("game with empty title tokens still matchable by similarity", () => {
    // "!!!" tokenizes to nothing but norm is "" → no similarity match either
    expect(
      countKeywordClones("tower", [
        { universeId: 1, name: "!!!", createdAt: daysAgo(1) },
      ], asOf),
    ).toBe(0);
  });

  it("token-subset rule matches", () => {
    const n = countKeywordClones("skibidi tower", [
      {
        universeId: 1,
        name: "Skibidi Tower Defense Mega",
        createdAt: daysAgo(1),
      },
      { universeId: 2, name: "Pizza Simulator", createdAt: daysAgo(1) },
    ], asOf);
    expect(n).toBe(1);
  });
});
