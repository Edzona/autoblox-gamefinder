import type { Logger } from "../lib/logger.js";
import type { JobContext } from "../roblox/discover.js";
import { normalizeTitle } from "../scoring/normalize.js";
import { chunk, type HttpClient } from "../roblox/client.js";

export type IpRiskFlag = "LOW_RISK" | "MEDIUM_RISK" | "HIGH_RISK";
export type IpRiskSource = "gemini" | "rules";

export interface IpRiskResult {
  flag: IpRiskFlag;
  source: IpRiskSource;
  reason: string;
}

const SEVERITY: Record<IpRiskFlag, number> = {
  LOW_RISK: 0,
  MEDIUM_RISK: 1,
  HIGH_RISK: 2,
};

// Normalized lowercase phrases; matched as whole-token sequences against the
// canonical token stream of term and summary. Diacritics are stripped so
// "pokémon" matches "pokemon" (ip-risk canonicalization only — normalizeTitle
// keeps its contract).
export const MAJOR_FRANCHISE_BLOCKLIST = Object.freeze([
  "pokemon",
  "pikachu",
  "nintendo",
  "mario",
  "luigi",
  "zelda",
  "kirby",
  "disney",
  "pixar",
  "marvel",
  "avengers",
  "spider man",
  "spiderman",
  "star wars",
  "dc comics",
  "batman",
  "superman",
  "warner bros",
  "dreamworks",
  "shrek",
  "universal pictures",
  "minions",
  "despicable me",
  "harry potter",
  "barbie",
  "hasbro",
  "transformers",
  "lego",
  "mattel",
  "sonic the hedgehog",
  "sega",
  "sanrio",
  "hello kitty",
  "spongebob",
  "nickelodeon",
  "peppa pig",
  "paw patrol",
  "bluey",
  "minecraft",
  "fortnite",
  "call of duty",
  "grand theft auto",
  "gta",
  "five nights at freddys",
  "fnaf",
  "squid game",
  "stranger things",
  "netflix",
  "godzilla",
  "studio ghibli",
  "totoro",
  "naruto",
  "one piece",
  "dragon ball",
  "demon slayer",
  "jujutsu kaisen",
  "attack on titan",
  "my hero academia",
  "chainsaw man",
  "sailor moon",
  "gundam",
  "evangelion",
  "digimon",
  "yu gi oh",
  "bleach",
  "hunter x hunter",
  "solo leveling",
  "genshin impact",
  "hoyoverse",
  "among us",
  "undertale",
  "hatsune miku",
  "taylor swift",
  "mcdonalds",
  "coca cola",
  "nike",
]);

const CREATOR_AUDIO_TOKENS = new Set([
  "youtuber",
  "streamer",
  "tiktoker",
  "vtuber",
  "creator",
  "animator",
  "influencer",
  "rapper",
  "singer",
  "musician",
  "song",
  "audio",
  "sound",
  "remix",
  "soundtrack",
  "artist",
]);

const HANDLE_RE = /@[\w]+/;

// ip-risk canonicalization: normalizeTitle + diacritic stripping, whole tokens.
function canonicalTokens(s: string): string[] {
  const noMarks = s
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  const norm = normalizeTitle(noMarks);
  return norm === "" ? [] : norm.split(" ");
}

const BLOCKLIST_TOKEN_SETS = MAJOR_FRANCHISE_BLOCKLIST.map((p) => ({
  phrase: p,
  tokens: p.split(" "),
}));

function containsPhrase(tokens: string[], phrase: string[]): boolean {
  if (phrase.length === 0 || tokens.length < phrase.length) return false;
  outer: for (let i = 0; i + phrase.length <= tokens.length; i++) {
    for (let k = 0; k < phrase.length; k++) {
      if (tokens[i + k] !== phrase[k]) continue outer;
    }
    return true;
  }
  return false;
}

export function classifyIpRiskByRules(
  term: string,
  summary?: string | null,
): IpRiskResult {
  const termTokens = canonicalTokens(term ?? "");
  const summaryTokens =
    summary !== undefined && summary !== null ? canonicalTokens(summary) : [];

  for (const { phrase, tokens } of BLOCKLIST_TOKEN_SETS) {
    if (
      containsPhrase(termTokens, tokens) ||
      containsPhrase(summaryTokens, tokens)
    ) {
      return {
        flag: "HIGH_RISK",
        source: "rules",
        reason: `blocklist:${phrase}`,
      };
    }
  }

  for (const tok of termTokens) {
    if (CREATOR_AUDIO_TOKENS.has(tok)) {
      return {
        flag: "MEDIUM_RISK",
        source: "rules",
        reason: `creator_or_audio:${tok}`,
      };
    }
  }
  for (const tok of summaryTokens) {
    if (CREATOR_AUDIO_TOKENS.has(tok)) {
      return {
        flag: "MEDIUM_RISK",
        source: "rules",
        reason: `creator_or_audio:${tok}`,
      };
    }
  }
  if (summary !== undefined && summary !== null && HANDLE_RE.test(summary)) {
    return {
      flag: "MEDIUM_RISK",
      source: "rules",
      reason: "creator_or_audio:@handle",
    };
  }
  return { flag: "LOW_RISK", source: "rules", reason: "no_ip_indicators" };
}

// ---------------------------------------------------------------------------
// Gemini
// ---------------------------------------------------------------------------

export const IP_RISK_PROMPT =
  "You classify internet meme and trend terms by intellectual-property takedown risk for a developer who wants to build a Roblox game themed on the term.\n" +
  "Return ip_risk_flag for each item:\n" +
  "- HIGH_RISK: the term centrally references a major commercial brand, franchise, character, anime or manga, film, TV show, video game, toy line, major-label musician, or studio-owned IP.\n" +
  "- MEDIUM_RISK: the term references an identifiable independent creator, streamer, YouTuber, musician, a specific song or audio clip, or an original character owned by an individual or small studio; or ownership is unclear.\n" +
  "- LOW_RISK: generic slang, catchphrases, public-domain material, broad concepts, or AI-generated anomalies with no identifiable owner.\n" +
  "When uncertain between two levels, choose the higher risk. reason must be one short sentence of at most 20 words. Return exactly one result per input item and echo term_norm unchanged.\n" +
  "Items:\n";

export interface IpRiskItem {
  term_norm: string;
  term: string;
  summary?: string | null;
}

interface GeminiResult {
  term_norm: string;
  ip_risk_flag: IpRiskFlag;
  reason: string;
}

function isGeminiResponse(
  v: unknown,
): v is { candidates: { content: { parts: { text?: unknown }[] } }[] } {
  return typeof v === "object" && v !== null && "candidates" in v;
}

function parseGeminiResults(body: unknown): GeminiResult[] | null {
  if (!isGeminiResponse(body)) return null;
  const text = body.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const results = (parsed as Record<string, unknown>).results;
  if (!Array.isArray(results)) return null;
  const out: GeminiResult[] = [];
  for (const r of results) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    if (
      typeof o.term_norm !== "string" ||
      typeof o.reason !== "string" ||
      (o.ip_risk_flag !== "LOW_RISK" &&
        o.ip_risk_flag !== "MEDIUM_RISK" &&
        o.ip_risk_flag !== "HIGH_RISK")
    ) {
      continue; // malformed item: caller falls back to rules
    }
    out.push({
      term_norm: o.term_norm,
      ip_risk_flag: o.ip_risk_flag,
      reason: o.reason,
    });
  }
  return out;
}

function combine(gemini: IpRiskResult, rules: IpRiskResult): IpRiskResult {
  const flag =
    SEVERITY[gemini.flag] >= SEVERITY[rules.flag]
      ? gemini.flag
      : rules.flag;
  return {
    flag,
    source: "gemini",
    reason: `${gemini.reason}; rules:${rules.reason}`,
  };
}

const GEMINI_BATCH = 25;

export async function classifyIpRiskWithGemini(
  client: HttpClient,
  opts: { apiKey: string; model: string },
  items: IpRiskItem[],
  logger: Logger,
): Promise<Map<string, IpRiskResult>> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${opts.model}:generateContent`;
  const out = new Map<string, IpRiskResult>();

  for (const batch of chunk(items, GEMINI_BATCH)) {
    const body = {
      contents: [
        {
          role: "user",
          parts: [
            {
              text:
                IP_RISK_PROMPT +
                JSON.stringify(
                  batch.map((i) => ({
                    term_norm: i.term_norm,
                    term: i.term,
                    summary: (i.summary ?? "").slice(0, 300),
                  })),
                ),
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            results: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  term_norm: { type: "STRING" },
                  ip_risk_flag: {
                    type: "STRING",
                    enum: ["LOW_RISK", "MEDIUM_RISK", "HIGH_RISK"],
                  },
                  reason: { type: "STRING" },
                },
                required: ["term_norm", "ip_risk_flag", "reason"],
              },
            },
          },
          required: ["results"],
        },
      },
    };
    // The API key travels in a header, never in the URL or logs.
    const res = await client.postJson(url, body, isGeminiResponse, {
      headers: { "x-goog-api-key": opts.apiKey },
      batchSize: batch.length,
    });
    const results = res.ok ? parseGeminiResults(res.data) : null;
    const byNorm = new Map((results ?? []).map((r) => [r.term_norm, r]));
    if (!res.ok) {
      logger.warn({
        msg: "gemini request failed; falling back to rules",
        source: "gemini",
        reason: `http status ${res.status ?? "network"}`,
        items: batch.length,
      });
    } else if (results === null) {
      logger.warn({
        msg: "gemini response unparseable; falling back to rules",
        source: "gemini",
        reason: "bad_json",
        items: batch.length,
      });
    }
    for (const item of batch) {
      const rules = classifyIpRiskByRules(item.term, item.summary);
      const g = byNorm.get(item.term_norm);
      if (g === undefined) {
        if (res.ok && results !== null) {
          logger.warn({
            msg: "gemini omitted item; falling back to rules",
            source: "gemini",
            reason: "missing_item",
            term_norm: item.term_norm,
          });
        }
        out.set(item.term_norm, rules);
      } else {
        out.set(
          item.term_norm,
          combine(
            { flag: g.ip_risk_flag, source: "gemini", reason: g.reason },
            rules,
          ),
        );
      }
    }
  }
  return out;
}

export type IpRiskClassifier = (
  items: IpRiskItem[],
) => Promise<Map<string, IpRiskResult>>;

export function createIpRiskClassifier(ctx: JobContext): IpRiskClassifier {
  const { args, config, client, logger } = ctx;
  if (args.dryRun) {
    return async (items) => {
      logger.info({ msg: "dry-run: would call gemini", items: items.length });
      return new Map(
        items.map((i) => [
          i.term_norm,
          classifyIpRiskByRules(i.term, i.summary),
        ]),
      );
    };
  }
  if (!config.geminiApiKey) {
    let warned = false;
    return async (items) => {
      if (!warned) {
        warned = true;
        logger.warn({
          msg: "GEMINI_API_KEY not set; using deterministic ip-risk rules",
          source: "gemini",
        });
      }
      return new Map(
        items.map((i) => [
          i.term_norm,
          classifyIpRiskByRules(i.term, i.summary),
        ]),
      );
    };
  }
  const apiKey = config.geminiApiKey;
  const model = config.geminiModel;
  return (items) =>
    classifyIpRiskWithGemini(client, { apiKey, model }, items, logger);
}
