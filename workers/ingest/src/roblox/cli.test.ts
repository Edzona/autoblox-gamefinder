import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { runCli } from "./cli.js";
import type { Persister } from "./persist.js";
import type { FetchLike } from "./client.js";

const KYM_FIXTURE = readFileSync(
  fileURLToPath(
    new URL("../../test/fixtures/kym_memes.rss", import.meta.url),
  ),
  "utf8",
);
const KYM_ROBOTS = "User-agent: *\nDisallow: /search\n";

const kymFetch =
  (opts: { failRobots?: boolean; failFeed?: boolean; onCall?: (url: string) => void } = {}): FetchLike =>
  (input, _init) => {
    opts.onCall?.(input);
    const respond = (status: number, body: string) =>
      Promise.resolve({
        status,
        ok: status >= 200 && status < 300,
        headers: { get: () => null },
        json: async () => JSON.parse(body),
        text: async () => body,
      });
    if (input.endsWith("/robots.txt")) {
      return respond(opts.failRobots ? 500 : 200, KYM_ROBOTS);
    }
    if (input.endsWith("/memes.rss")) {
      return respond(opts.failFeed ? 500 : 200, KYM_FIXTURE);
    }
    return respond(404, "{}");
  };

const FIXTURE = fileURLToPath(
  new URL("../../test/fixtures/poll.json", import.meta.url),
);

const captureLines = () => {
  const lines: string[] = [];
  return {
    lines,
    sink: (_level: string, line: string) => {
      lines.push(line);
    },
  };
};

function spyPersister(): Persister & { calls: Record<string, number> } {
  const calls: Record<string, number> = {};
  const bump = (k: string) => {
    calls[k] = (calls[k] ?? 0) + 1;
  };
  return {
    calls,
    upsertGames: async (rows) => {
      bump("upsertGames");
      return rows.length;
    },
    upsertSnapshots: async (rows) => {
      bump("upsertSnapshots");
      return rows.length;
    },
    upsertPasses: async (rows) => {
      bump("upsertPasses");
      return rows.length;
    },
    markPassesEnriched: async () => {
      bump("markPassesEnriched");
    },
    loadTrackedUniverseIds: async () => {
      bump("loadTrackedUniverseIds");
      return [101, 102, 103];
    },
    loadRisingCandidates: async () => {
      bump("loadRisingCandidates");
      return [];
    },
    refreshScores: async () => {
      bump("refreshScores");
      return 3;
    },
    upsertMediaTrends: async (rows) => {
      bump("upsertMediaTrends");
      return rows.length;
    },
    loadIpRiskByTermNorm: async () => {
      bump("loadIpRiskByTermNorm");
      return new Map();
    },
    loadTrendsNeedingIpRisk: async () => {
      bump("loadTrendsNeedingIpRisk");
      return [];
    },
    updateIpRisk: async (rows) => {
      bump("updateIpRisk");
      return rows.length;
    },
    matchTrendsToRoblox: async () => {
      bump("matchTrendsToRoblox");
      return 0;
    },
  };
}

const fastDeps = {
  sleep: async () => {},
  random: () => 0.5,
};

describe("runCli", () => {
  it("dry-run poll with fixture writes nothing and needs no Supabase env", async () => {
    const { lines, sink } = captureLines();
    const code = await runCli(
      [
        "--job=poll",
        "--dry-run",
        "--universe-ids=101,102,103",
        `--fixture=${FIXTURE}`,
      ],
      { ...fastDeps, sink, env: {} },
    );
    expect(code).toBe(0);
    const summary = lines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((l) => l.msg === "run summary");
    expect(summary).toBeDefined();
    expect(summary!.items_would_write).toBe(3);
    expect(summary!.items_fetched).toBe(3);
    expect(summary!.errors).toBe(0);
    // batched request log lines present
    const http = lines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.msg === "http request");
    expect(http.length).toBeGreaterThanOrEqual(2);
    expect(http.every((l) => l.batch_size === 3)).toBe(true);
    // dry-run persister logged the would-write
    expect(lines.some((l) => l.includes("items_would_write"))).toBe(true);
  });

  it("live-mode poll with injected persister records writes", async () => {
    const spy = spyPersister();
    const { sink } = captureLines();
    const code = await runCli(
      [
        "--job=poll",
        "--universe-ids=101,102,103",
        `--fixture=${FIXTURE}`,
      ],
      { ...fastDeps, sink, env: {}, persister: spy },
    );
    expect(code).toBe(0);
    expect(spy.calls.upsertSnapshots).toBe(1);
    expect(spy.calls.upsertGames).toBe(1);
  });

  it("live-mode without injected persister and without env fails fatally", async () => {
    const { sink } = captureLines();
    const code = await runCli(
      ["--job=poll", "--universe-ids=101"],
      { ...fastDeps, sink, env: {} },
    );
    expect(code).toBe(1);
  });

  it("no job prints usage and exits 0", async () => {
    const { sink } = captureLines();
    const code = await runCli(["--dry-run"], { ...fastDeps, sink, env: {} });
    expect(code).toBe(0);
  });

  it("invalid job exits non-zero", async () => {
    const { sink } = captureLines();
    const code = await runCli(["--job=bogus"], { ...fastDeps, sink, env: {} });
    expect(code).toBe(2);
  });

  it("trends dry-run: zero serpapi/gemini calls, 'trend normalized' lines carry ip_risk", async () => {
    const { lines, sink } = captureLines();
    const urls: string[] = [];
    const code = await runCli(["--job=trends", "--dry-run"], {
      ...fastDeps,
      sink,
      env: { SERPAPI_KEY: "x", GEMINI_API_KEY: "y" },
      fetch: kymFetch({ onCall: (u) => urls.push(u) }),
      now: () => new Date("2026-12-30T00:00:00Z"),
    });
    expect(code).toBe(0);
    const parsed = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    // only KYM hosts were fetched — no serpapi/gemini
    expect(urls.every((u) => u.includes("knowyourmeme.com"))).toBe(true);
    const normalized = parsed.filter((l) => l.msg === "trend normalized");
    expect(normalized.length).toBeGreaterThanOrEqual(4);
    for (const n of normalized) {
      expect(n).toHaveProperty("ip_risk_flag");
      expect(n).toHaveProperty("velocity_score");
      expect(n.trend_score_version).toBe("tv1");
    }
    // fixture items: Pikachu → HIGH, Six Seven → LOW
    const pika = normalized.find((n) => n.term === "Pikachu Tax Return")!;
    expect(pika.ip_risk_flag).toBe("HIGH_RISK");
    const six = normalized.find((n) => n.term === "Six Seven")!;
    expect(six.ip_risk_flag).toBe("LOW_RISK");
    // dry-run persister logged would-write, summary shows items_would_write
    expect(lines.some((l) => l.includes("items_would_write"))).toBe(true);
    const summary = parsed.find((l) => l.msg === "run summary")!;
    expect(summary.warnings).toBeGreaterThanOrEqual(1); // missing-<link> item
    expect(summary.errors).toBe(0);
  });

  it("trends dry-run falls back to the bundled fixture on live KYM failure", async () => {
    const { lines, sink } = captureLines();
    const code = await runCli(["--job=trends", "--dry-run"], {
      ...fastDeps,
      sink,
      env: {},
      fetch: kymFetch({ failRobots: true }),
      now: () => new Date("2026-12-30T00:00:00Z"),
    });
    expect(code).toBe(0);
    expect(
      lines.some((l) =>
        l.includes("kym live fetch failed; using bundled fixture"),
      ),
    ).toBe(true);
    const parsed = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(
      parsed.filter((l) => l.msg === "trend normalized").length,
    ).toBeGreaterThanOrEqual(4);
  });

  it("trends live mode with failing fetch exits 1", async () => {
    const { sink } = captureLines();
    const spy = spyPersister();
    const code = await runCli(["--job=trends"], {
      ...fastDeps,
      sink,
      env: {},
      fetch: kymFetch({ failRobots: true, failFeed: true }),
      persister: spy,
      now: () => new Date("2026-12-30T00:00:00Z"),
    });
    expect(code).toBe(1);
    expect(spy.calls.upsertMediaTrends).toBeUndefined();
  });

  it("trends dry-run never constructs a Supabase persister", async () => {
    const { lines, sink } = captureLines();
    const code = await runCli(["--job=trends", "--dry-run"], {
      ...fastDeps,
      sink,
      env: {}, // no SUPABASE_* env: a real persister would fail to construct
      fetch: kymFetch(),
      now: () => new Date("2026-12-30T00:00:00Z"),
    });
    expect(code).toBe(0);
    expect(
      lines.some((l) => l.includes("dry-run: would write")),
    ).toBe(true);
  });

  it("ip-risk dry-run with --keywords classifies ad-hoc terms, writes nothing", async () => {
    const { lines, sink } = captureLines();
    const code = await runCli(
      [
        "--job=ip-risk",
        "--dry-run",
        "--keywords=pikachu tax return,six seven,chicken jockey sound",
      ],
      { ...fastDeps, sink, env: {} },
    );
    expect(code).toBe(0);
    const parsed = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    const classified = parsed.filter((l) =>
      String(l.msg).startsWith("ip-risk classified"),
    );
    expect(classified).toHaveLength(3);
    expect(classified.find((c) => c.term_norm === "pikachu tax return")!.ip_risk_flag).toBe("HIGH_RISK");
    expect(classified.find((c) => c.term_norm === "six seven")!.ip_risk_flag).toBe("LOW_RISK");
    expect(classified.find((c) => c.term_norm === "chicken jockey sound")!.ip_risk_flag).toBe("MEDIUM_RISK");
  });

  it("match dry-run calls the rpc stub", async () => {
    const { lines, sink } = captureLines();
    const code = await runCli(["--job=match", "--dry-run"], {
      ...fastDeps,
      sink,
      env: {},
    });
    expect(code).toBe(0);
    expect(
      lines.some((l) => l.includes("would call rpc match_trends_to_roblox")),
    ).toBe(true);
  });

  it("dry-run score job never calls a real persister", async () => {
    const { lines, sink } = captureLines();
    const code = await runCli(["--job=score", "--dry-run"], {
      ...fastDeps,
      sink,
      env: {},
    });
    expect(code).toBe(0);
    expect(
      lines.some((l) => l.includes("would call rpc refresh_game_scores")),
    ).toBe(true);
  });
});
