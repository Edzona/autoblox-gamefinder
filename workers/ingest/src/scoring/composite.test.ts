import { describe, expect, it } from "vitest";
import { opportunityScore } from "./composite.js";

describe("opportunityScore", () => {
  it("null propagation", () => {
    const base = {
      ccuGrowth48h: 1,
      mbv: 0.2,
      visitEfficiency: 10,
      keywordClones14d: 3,
    };
    for (const k of Object.keys(base) as (keyof typeof base)[]) {
      const input = { ...base, [k]: null };
      expect(opportunityScore(input)).toBeNull();
    }
  });

  it("hand-computed value", () => {
    // growth=1.5 → capped 1.5/3=0.5; mbv=0.25 → 0.5; ve=25 → 0.5
    // weighted = 0.4*0.5+0.3*0.5+0.3*0.5 = 0.5; clones=9 → 1/(1+log10(10)) = 1/2
    // score = 100*0.5*0.5 = 25
    expect(
      opportunityScore({
        ccuGrowth48h: 1.5,
        mbv: 0.25,
        visitEfficiency: 25,
        keywordClones14d: 9,
      }),
    ).toBeCloseTo(25, 9);
  });

  it("caps apply", () => {
    // all terms saturate → weighted=1; clones=0 → penalty=1 → 100
    expect(
      opportunityScore({
        ccuGrowth48h: 99,
        mbv: 99,
        visitEfficiency: 99,
        keywordClones14d: 0,
      }),
    ).toBeCloseTo(100, 9);
  });

  it("negative growth clamps to 0 contribution", () => {
    expect(
      opportunityScore({
        ccuGrowth48h: -5,
        mbv: 0,
        visitEfficiency: 0,
        keywordClones14d: 0,
      }),
    ).toBeCloseTo(0, 9);
  });

  it("saturation penalty lowers score", () => {
    const low = opportunityScore({
      ccuGrowth48h: 1.5,
      mbv: 0.25,
      visitEfficiency: 25,
      keywordClones14d: 0,
    })!;
    const high = opportunityScore({
      ccuGrowth48h: 1.5,
      mbv: 0.25,
      visitEfficiency: 25,
      keywordClones14d: 999,
    })!;
    expect(low).toBeCloseTo(50, 9);
    expect(high).toBeCloseTo(12.5, 9); // 50 * 1/(1+log10(1000)) = 50/4
    expect(high).toBeLessThan(low);
  });
});
