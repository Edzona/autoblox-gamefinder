import { describe, expect, it } from "vitest";
import {
  kymRecencyScore,
  risingQueryScore,
  trendsScore,
  trendVelocityScore,
} from "./trendVelocity.js";
import { gapScore } from "./metrics.js";

const NOW = new Date("2026-12-30T00:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

describe("kymRecencyScore", () => {
  it("age 0 → 100", () => {
    expect(kymRecencyScore(NOW, NOW)).toBeCloseTo(100, 9);
  });
  it("age = KYM_DECAY_DAYS → 100/e", () => {
    expect(kymRecencyScore(daysAgo(7), NOW)).toBeCloseTo(
      36.787944117144235,
      9,
    );
  });
  it("future pubDate → 100 (negative age clamped to 0)", () => {
    expect(kymRecencyScore(daysAgo(-3), NOW)).toBeCloseTo(100, 9);
  });
  it("invalid input → null", () => {
    expect(kymRecencyScore(null, NOW)).toBeNull();
    expect(kymRecencyScore(new Date("bogus"), NOW)).toBeNull();
  });
});

describe("risingQueryScore", () => {
  it("breakout → 100", () => {
    expect(risingQueryScore({ risePct: null, breakout: true })).toBe(100);
    expect(risingQueryScore({ risePct: 10, breakout: true })).toBe(100);
  });
  it("pct 5000 → 100", () => {
    expect(
      risingQueryScore({ risePct: 5000, breakout: false }),
    ).toBeCloseTo(100, 9);
  });
  it("pct 0 → 0", () => {
    expect(risingQueryScore({ risePct: 0, breakout: false })).toBeCloseTo(0, 9);
  });
  it("pct 1250 → log-scaled", () => {
    expect(risingQueryScore({ risePct: 1250, breakout: false })).toBeCloseTo(
      (100 * Math.log10(1251)) / Math.log10(5001),
      9,
    );
  });
  it("huge pct clamps to 100", () => {
    expect(risingQueryScore({ risePct: 1e9, breakout: false })).toBe(100);
  });
  it("null / negative / NaN → null", () => {
    expect(risingQueryScore({ risePct: null, breakout: false })).toBeNull();
    expect(risingQueryScore({ risePct: -5, breakout: false })).toBeNull();
    expect(risingQueryScore({ risePct: NaN, breakout: false })).toBeNull();
    expect(
      risingQueryScore({ risePct: Infinity, breakout: false }),
    ).toBeNull();
  });
});

describe("trendsScore", () => {
  it("max 80 in 1 region → 65", () => {
    expect(
      trendsScore([{ region: "US", score: 80 }]),
    ).toBeCloseTo(65, 9);
  });
  it("max 80 in all 4 regions → 80", () => {
    expect(
      trendsScore([
        { region: "US", score: 80 },
        { region: "ID", score: 10 },
        { region: "BR", score: 50 },
        { region: "JP", score: 20 },
      ]),
    ).toBeCloseTo(80, 9);
  });
  it("two queries in the same region count once", () => {
    expect(
      trendsScore([
        { region: "US", score: 80 },
        { region: "US", score: 40 },
      ]),
    ).toBeCloseTo(65, 9);
  });
  it("null scores are ignored; none → null", () => {
    expect(trendsScore([{ region: "US", score: null }])).toBeNull();
    expect(trendsScore([])).toBeNull();
    expect(
      trendsScore([
        { region: "US", score: null },
        { region: "BR", score: 60 },
      ]),
    ).toBeCloseTo(60 * (0.75 + 0.25 / 4), 9);
  });
  it("NaN scores are ignored", () => {
    expect(trendsScore([{ region: "US", score: NaN }])).toBeNull();
  });
});

describe("trendVelocityScore", () => {
  it("T=80, K=50 → 0.7*80+0.3*50 = 71", () => {
    expect(trendVelocityScore({ T: 80, K: 50 })).toBeCloseTo(71, 9);
  });
  it("only T → T", () => {
    expect(trendVelocityScore({ T: 80, K: null })).toBeCloseTo(80, 9);
  });
  it("only K → K", () => {
    expect(trendVelocityScore({ T: null, K: 50 })).toBeCloseTo(50, 9);
  });
  it("both null → null", () => {
    expect(trendVelocityScore({ T: null, K: null })).toBeNull();
  });
  it("NaN inputs treated as missing", () => {
    expect(trendVelocityScore({ T: NaN, K: NaN })).toBeNull();
    expect(trendVelocityScore({ T: NaN, K: 50 })).toBeCloseTo(50, 9);
    expect(trendVelocityScore({ T: Infinity, K: null })).toBeNull();
  });
  it("clamps to [0,100]", () => {
    expect(trendVelocityScore({ T: 200, K: 200 })).toBe(100);
  });
});

describe("gapScore applied to velocity (gap radar)", () => {
  it("velocity 80, matched counts 0/9/99", () => {
    expect(gapScore(80, 0)).toBeCloseTo(80, 9);
    expect(gapScore(80, 9)).toBeCloseTo(40, 9);
    expect(gapScore(80, 99)).toBeCloseTo(26.666666666666668, 9);
  });
  it("NaN / Infinity → null", () => {
    expect(gapScore(NaN, 0)).toBeNull();
    expect(gapScore(80, NaN)).toBeNull();
    expect(gapScore(80, Infinity)).toBeNull();
    expect(gapScore(Infinity, 0)).toBeNull();
  });
});
