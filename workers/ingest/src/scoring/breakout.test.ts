import { describe, expect, it } from "vitest";
import { isMicroBreakout } from "./breakout.js";

const T = { minCcu: 50, minMbv: 0.05, minCcuGrowth: 0.5 };

describe("isMicroBreakout", () => {
  it("rising when ccu and mbv both pass", () => {
    const r = isMicroBreakout(
      { ccuNow: 100, mbv: 0.1, ccuGrowth48h: null },
      T,
    );
    expect(r.rising).toBe(true);
    expect(r.reasons.length).toBeGreaterThan(0);
  });

  it("rising via growth alone", () => {
    expect(
      isMicroBreakout({ ccuNow: 100, mbv: 0.01, ccuGrowth48h: 0.6 }, T)
        .rising,
    ).toBe(true);
  });

  it("not rising when ccu below floor", () => {
    expect(
      isMicroBreakout({ ccuNow: 49, mbv: 1, ccuGrowth48h: 1 }, T).rising,
    ).toBe(false);
  });

  it("not rising when neither mbv nor growth pass", () => {
    expect(
      isMicroBreakout({ ccuNow: 100, mbv: 0.04, ccuGrowth48h: 0.4 }, T)
        .rising,
    ).toBe(false);
  });

  it("boundary values count", () => {
    expect(
      isMicroBreakout({ ccuNow: 50, mbv: 0.05, ccuGrowth48h: null }, T)
        .rising,
    ).toBe(true);
  });

  it("null inputs cannot satisfy conditions", () => {
    expect(
      isMicroBreakout({ ccuNow: null, mbv: null, ccuGrowth48h: null }, T)
        .rising,
    ).toBe(false);
    expect(
      isMicroBreakout({ ccuNow: 100, mbv: null, ccuGrowth48h: null }, T)
        .rising,
    ).toBe(false);
  });
});
