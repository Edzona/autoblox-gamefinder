import { describe, expect, it } from "vitest";
import {
  extractBigrams,
  normalizeTitle,
  titleTokens,
  trigramSimilarity,
} from "./normalize.js";

describe("normalizeTitle / titleTokens", () => {
  it("strips bracket tags and emoji", () => {
    expect(titleTokens("[UPDATE] Skibidi Tower (NEW!)")).toEqual([
      "skibidi",
      "tower",
    ]);
  });

  it("emoji-only title normalizes to empty", () => {
    expect(normalizeTitle("🗼🧠🔥")).toBe("");
    expect(titleTokens("🗼🧠🔥")).toEqual([]);
  });

  it("stopword-only title gives no tokens", () => {
    expect(titleTokens("The New Update")).toEqual([]);
  });

  it("empty string", () => {
    expect(normalizeTitle("")).toBe("");
    expect(titleTokens("")).toEqual([]);
  });

  it("full-width characters normalize via NFKC", () => {
    expect(normalizeTitle("ＴＯＷＥＲ")).toBe("tower");
    expect(titleTokens("ＴＯＷＥＲ ＤＥＦＥＮＳＥ")).toEqual([
      "tower",
      "defense",
    ]);
  });

  it("dedupes tokens preserving order", () => {
    expect(titleTokens("Tower Tower Rush Tower")).toEqual([
      "tower",
      "rush",
    ]);
  });

  it("drops single-char tokens and strips punctuation", () => {
    expect(titleTokens("Steal a Brainrot!")).toEqual([
      "steal",
      "brainrot",
    ]);
  });
});

describe("extractBigrams", () => {
  it("empty for <2 tokens", () => {
    expect(extractBigrams("")).toEqual([]);
    expect(extractBigrams("Tower")).toEqual([]);
  });

  it("adjacent pairs joined with a space", () => {
    expect(extractBigrams("Skibidi Tower Rush")).toEqual([
      "skibidi tower",
      "tower rush",
    ]);
  });

  it("deduped", () => {
    // titleTokens already dedupes tokens, so a repeated pair cannot occur;
    // verify dedupe still holds for direct calls
    expect(extractBigrams("a b a b")).toEqual([]);
    expect(extractBigrams("Tower Defense Tower")).toEqual([
      "tower defense",
      "defense tower",
    ]);
  });
});

describe("trigramSimilarity", () => {
  it("identical strings → 1", () => {
    expect(trigramSimilarity("skibidi tower", "skibidi tower")).toBe(1);
  });

  it("disjoint strings → 0", () => {
    expect(trigramSimilarity("abc", "xyz")).toBe(0);
  });

  it("pg_trgm known value", () => {
    // extensions.similarity('word','two words') = 0.36363637 (pg_trgm)
    expect(trigramSimilarity("word", "two words")).toBeCloseTo(
      0.36363637,
      6,
    );
  });

  it("both empty → 0", () => {
    expect(trigramSimilarity("", "")).toBe(0);
  });
});
