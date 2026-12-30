import { SCORING } from "./constants.js";

const BRACKETED_RE = /\[.*?\]|\(.*?\)|【.*?】/gu;
const EMOJI_PUNCT_RE =
  /[\p{Extended_Pictographic}\p{P}\p{S}\uFE0E\uFE0F\u200D]/gu;
const WS_RE = /\s+/g;

export function normalizeTitle(title: string): string {
  if (typeof title !== "string") return "";
  let s = title.normalize("NFKC").toLowerCase();
  s = s.replace(BRACKETED_RE, " ");
  s = s.replace(EMOJI_PUNCT_RE, " ");
  s = s.replace(WS_RE, " ").trim();
  return s;
}

const STOPWORDS = new Set(SCORING.STOPWORDS);

export function titleTokens(title: string): string[] {
  const norm = normalizeTitle(title);
  if (norm === "") return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of norm.split(" ")) {
    if (tok.length < 2) continue;
    if (STOPWORDS.has(tok)) continue;
    if (seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
  }
  return out;
}

export function extractBigrams(title: string): string[] {
  const tokens = titleTokens(title);
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    const bg = `${tokens[i]} ${tokens[i + 1]}`;
    if (seen.has(bg)) continue;
    seen.add(bg);
    out.push(bg);
  }
  return out;
}

// Reproduces pg_trgm similarity(): lowercase, split on non-alphanumerics,
// each word padded with two spaces, set of 3-grams, |A∩B| / |A∪B|.
function trigramSet(s: string): Set<string> {
  const words = s
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((w) => w.length > 0);
  const grams = new Set<string>();
  for (const w of words) {
    const padded = `  ${w} `;
    for (let i = 0; i + 3 <= padded.length; i++) {
      grams.add(padded.slice(i, i + 3));
    }
  }
  return grams;
}

export function trigramSimilarity(a: string, b: string): number {
  const sa = trigramSet(a);
  const sb = trigramSet(b);
  if (sa.size === 0 && sb.size === 0) return 0;
  let inter = 0;
  const [small, large] = sa.size <= sb.size ? [sa, sb] : [sb, sa];
  for (const g of small) {
    if (large.has(g)) inter++;
  }
  const union = sa.size + sb.size - inter;
  if (union === 0) return 0;
  return inter / union;
}
