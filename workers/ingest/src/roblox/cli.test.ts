import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { runCli } from "./cli.js";
import type { Persister } from "./persist.js";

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
