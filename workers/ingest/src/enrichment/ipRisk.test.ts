import { describe, expect, it } from "vitest";
import {
  classifyIpRiskByRules,
  classifyIpRiskWithGemini,
  createIpRiskClassifier,
  type IpRiskItem,
} from "./ipRisk.js";
import { HttpClient, type FetchLike } from "../roblox/client.js";
import { createLogger, type LogLevel } from "../lib/logger.js";
import { parseCliArgs } from "../lib/args.js";
import { loadConfig } from "../lib/config.js";
import type { JobContext } from "../roblox/discover.js";
import type { Persister } from "../roblox/persist.js";

describe("classifyIpRiskByRules", () => {
  it("franchise term → HIGH", () => {
    const r = classifyIpRiskByRules("Pikachu Tax Return");
    expect(r.flag).toBe("HIGH_RISK");
    expect(r.source).toBe("rules");
    expect(r.reason).toBe("blocklist:pikachu");
  });
  it("diacritics (Pokémon) → HIGH", () => {
    expect(classifyIpRiskByRules("Pokémon Craze").flag).toBe("HIGH_RISK");
  });
  it("token boundary: 'Marion Dance' is not HIGH", () => {
    expect(classifyIpRiskByRules("Marion Dance").flag).not.toBe("HIGH_RISK");
  });
  it("multi-word phrase: 'Spider-Man Pointing' → HIGH", () => {
    const r = classifyIpRiskByRules("Spider-Man Pointing");
    expect(r.flag).toBe("HIGH_RISK");
    expect(r.reason).toBe("blocklist:spider man");
  });
  it("creator/audio term or summary → MEDIUM", () => {
    expect(
      classifyIpRiskByRules("Chicken Jockey Sound").flag,
    ).toBe("MEDIUM_RISK");
    expect(
      classifyIpRiskByRules("Dance Thing", "viral audio from YouTuber x")
        .flag,
    ).toBe("MEDIUM_RISK");
  });
  it("@handle in summary → MEDIUM", () => {
    expect(
      classifyIpRiskByRules("Some Dance", "clip by @cluckmaster9000").flag,
    ).toBe("MEDIUM_RISK");
  });
  it("generic slang → LOW", () => {
    const r = classifyIpRiskByRules("Six Seven");
    expect(r.flag).toBe("LOW_RISK");
    expect(r.reason).toBe("no_ip_indicators");
  });
  it("empty term → LOW with reason", () => {
    const r = classifyIpRiskByRules("");
    expect(r.flag).toBe("LOW_RISK");
    expect(r.reason).toBe("no_ip_indicators");
  });
});

// --- gemini / classifier ----------------------------------------------------

const captureLines = () => {
  const lines: { level: LogLevel; fields: Record<string, unknown> }[] = [];
  return {
    lines,
    logger: createLogger(
      {},
      (level: LogLevel, line: string) =>
        lines.push({ level, fields: JSON.parse(line) }),
    ),
  };
};

const geminiOkBody = (results: unknown[]) =>
  JSON.stringify({
    candidates: [
      {
        content: {
          parts: [{ text: JSON.stringify({ results }) }],
        },
      },
    ],
  });

function clientFor(fetch: FetchLike, logger = createLogger({}, () => {})) {
  return new HttpClient({
    fetch,
    sleep: async () => {},
    random: () => 0.5,
    now: () => Date.now(),
    logger,
    timeoutMs: 5000,
    userAgent: "test/1.0",
    minIntervalMs: 0,
  });
}

const jsonRes = (status: number, body: string) =>
  Promise.resolve({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    json: async () => JSON.parse(body),
    text: async () => body,
  });

const ITEMS: IpRiskItem[] = [
  {
    term_norm: "pikachu tax return",
    term: "Pikachu Tax Return",
    summary: "meme",
  },
  { term_norm: "six seven", term: "Six Seven", summary: "slang" },
];

describe("classifyIpRiskWithGemini", () => {
  it("happy path: gemini results used; key sent via header", async () => {
    let seenKey: string | undefined;
    let seenUrl = "";
    const fetch: FetchLike = (input, init) => {
      seenUrl = input;
      seenKey = init?.headers?.["x-goog-api-key"];
      return jsonRes(
        200,
        geminiOkBody([
          {
            term_norm: "pikachu tax return",
            ip_risk_flag: "HIGH_RISK",
            reason: "major franchise",
          },
          {
            term_norm: "six seven",
            ip_risk_flag: "LOW_RISK",
            reason: "generic slang",
          },
        ]),
      );
    };
    const out = await classifyIpRiskWithGemini(
      clientFor(fetch),
      { apiKey: "SECRET-KEY", model: "m" },
      ITEMS,
      createLogger({}, () => {}),
    );
    expect(seenKey).toBe("SECRET-KEY");
    expect(seenUrl).not.toContain("SECRET-KEY");
    expect(seenUrl).not.toContain("key=");
    expect(out.get("six seven")!.flag).toBe("LOW_RISK");
    expect(out.get("six seven")!.source).toBe("gemini");
  });

  it("gemini LOW cannot downgrade rules HIGH blocklist", async () => {
    const fetch: FetchLike = () =>
      jsonRes(
        200,
        geminiOkBody([
          {
            term_norm: "pikachu tax return",
            ip_risk_flag: "LOW_RISK",
            reason: "model says fine",
          },
        ]),
      );
    const out = await classifyIpRiskWithGemini(
      clientFor(fetch),
      { apiKey: "k", model: "m" },
      [ITEMS[0]!],
      createLogger({}, () => {}),
    );
    expect(out.get("pikachu tax return")!.flag).toBe("HIGH_RISK");
    expect(out.get("pikachu tax return")!.source).toBe("gemini");
  });

  it("bad JSON → rules fallback + warn", async () => {
    const fetch: FetchLike = () =>
      jsonRes(200, JSON.stringify({ candidates: [] }));
    const { lines, logger } = captureLines();
    const out = await classifyIpRiskWithGemini(
      clientFor(fetch, logger),
      { apiKey: "k", model: "m" },
      ITEMS,
      logger,
    );
    expect(out.get("pikachu tax return")!.flag).toBe("HIGH_RISK");
    expect(out.get("pikachu tax return")!.source).toBe("rules");
    expect(
      lines.some((l) => l.level === "warn" && l.fields.source === "gemini"),
    ).toBe(true);
  });

  it("api key never appears in any logged line", async () => {
    const fetch: FetchLike = () => jsonRes(500, "{}");
    const { lines, logger } = captureLines();
    await classifyIpRiskWithGemini(
      clientFor(fetch, logger),
      { apiKey: "SUPER-SECRET-123", model: "m" },
      ITEMS,
      logger,
    );
    expect(lines.every((l) => !JSON.stringify(l.fields).includes("SUPER-SECRET-123"))).toBe(
      true,
    );
  });
});

function ctxFor(env: Record<string, string | undefined>, dryRun: boolean, fetch: FetchLike): JobContext {
  const { logger } = captureLines();
  return {
    args: parseCliArgs(dryRun ? ["--job=ip-risk", "--dry-run"] : ["--job=ip-risk"]),
    config: loadConfig(env),
    client: clientFor(fetch, logger),
    persister: {} as Persister,
    logger,
    now: () => new Date("2026-12-30T00:00:00Z"),
  };
}

describe("createIpRiskClassifier", () => {
  it("dry-run with key never calls fetch", async () => {
    let called = 0;
    const fetch: FetchLike = () => {
      called++;
      return jsonRes(200, "{}");
    };
    const classify = createIpRiskClassifier(
      ctxFor({ GEMINI_API_KEY: "k" }, true, fetch),
    );
    const out = await classify(ITEMS);
    expect(called).toBe(0);
    expect(out.get("pikachu tax return")!.flag).toBe("HIGH_RISK");
  });

  it("no key → warn once + rules", async () => {
    let called = 0;
    const fetch: FetchLike = () => {
      called++;
      return jsonRes(200, "{}");
    };
    const { lines, logger } = captureLines();
    const ctx = ctxFor({}, false, fetch);
    ctx.logger = logger;
    const classify = createIpRiskClassifier(ctx);
    await classify(ITEMS);
    await classify(ITEMS);
    expect(called).toBe(0);
    const warns = lines.filter(
      (l) =>
        l.level === "warn" &&
        String(l.fields.msg).includes("GEMINI_API_KEY not set"),
    );
    expect(warns).toHaveLength(1);
  });
});
