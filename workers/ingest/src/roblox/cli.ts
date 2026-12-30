import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseCliArgs, ArgError, JOBS } from "../lib/args.js";
import { createLogger, type Logger, type LogSink } from "../lib/logger.js";
import { loadConfig, type Config } from "../lib/config.js";
import { HttpClient, type FetchLike } from "./client.js";
import {
  createDryRunPersister,
  createSupabasePersister,
  type Persister,
} from "./persist.js";
import { runDiscover, type JobContext, type JobResult } from "./discover.js";
import { runPoll } from "./pollSnapshots.js";
import { runEnrichPasses } from "./enrichPasses.js";
import { runTrends } from "../trends/job.js";
import { runIpRisk } from "../enrichment/ipRiskJob.js";
import { runMatch } from "../trends/matchJob.js";

const USAGE = `Usage: ingest --job=<${JOBS.join("|")}> [options]

Options:
  --dry-run               no DB writes, no paid calls (default: off)
  --job <name>            one of: ${JOBS.join(", ")}
  --limit <n>             cap items processed
  --place-ids a,b         seed place IDs (discover)
  --keywords a,b          search keywords (discover)
  --universe-ids a,b      universe IDs (poll/passes)
  --fixture <path>        offline fixture: JSON map of "GET <path>?<query>" to {status, body}
  --help
`;

function packageVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

interface FixtureEntry {
  status?: number;
  body?: unknown;
}

function createFixtureFetch(fixturePath: string, logger: Logger): FetchLike {
  const raw = JSON.parse(readFileSync(fixturePath, "utf8")) as Record<
    string,
    FixtureEntry | unknown
  >;
  const entries = Object.entries(raw);
  return async (input: string) => {
    const u = new URL(input);
    const key = `${u.pathname}${u.search}`;
    let hit: FixtureEntry | undefined;
    for (const [k, v] of entries) {
      const m = /^GET\s+(.+)$/.exec(k);
      if (!m) continue;
      const pattern = m[1]!;
      const match = pattern.endsWith("*")
        ? key.startsWith(pattern.slice(0, -1))
        : key === pattern;
      if (match) {
        hit = v as FixtureEntry;
        break;
      }
    }
    if (!hit) {
      logger.warn({ msg: "fixture miss", path: key });
      return {
        status: 404,
        ok: false,
        headers: { get: () => null },
        json: async () => ({ errors: [{ code: 0, message: "fixture miss" }] }),
        text: async () =>
          JSON.stringify({ errors: [{ code: 0, message: "fixture miss" }] }),
      };
    }
    const status = hit.status ?? 200;
    const body = "body" in hit ? hit.body : hit;
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: () => null },
      json: async () => (typeof body === "string" ? JSON.parse(body) : body),
      text: async () =>
        typeof body === "string" ? body : JSON.stringify(body),
    };
  };
}

export interface CliDeps {
  env?: Record<string, string | undefined>;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => Date;
  sink?: LogSink;
  persister?: Persister;
}

export async function runCli(
  argv: string[],
  deps: CliDeps = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const runId = crypto.randomUUID();

  let args;
  try {
    args = parseCliArgs(argv);
  } catch (e) {
    const log = createLogger({ run_id: runId, job: "none", dry_run: false }, deps.sink);
    if (e instanceof ArgError) {
      log.error({ msg: "invalid arguments", error: e.message });
      return 2;
    }
    throw e;
  }

  if (args.help || !args.job) {
    const log = createLogger(
      { run_id: runId, job: args.job ?? "none", dry_run: args.dryRun },
      deps.sink,
    );
    if (!args.job) {
      log.warn({ msg: "no --job given" });
    }
    process.stdout.write(USAGE);
    return 0;
  }

  const logger = createLogger(
    { run_id: runId, job: args.job, dry_run: args.dryRun },
    deps.sink,
  );
  const config: Config = loadConfig(env);

  const realFetch: FetchLike = deps.fetch ?? (async (input, init) => {
    const res = await fetch(input, init as RequestInit);
    return {
      status: res.status,
      ok: res.ok,
      headers: res.headers,
      json: () => res.json(),
      text: () => res.text(),
    };
  });
  const fetchImpl = args.fixture
    ? createFixtureFetch(args.fixture, logger)
    : realFetch;

  const client = new HttpClient({
    fetch: fetchImpl,
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    random: deps.random ?? Math.random,
    now: deps.now ? () => deps.now!().getTime() : () => Date.now(),
    logger,
    timeoutMs: config.ingestTimeoutMs,
    userAgent: `BloxRadar-Ingest/${packageVersion()} (+${config.ingestContactUrl})`,
    hostMinIntervalMs: { "knowyourmeme.com": 2000 },
  });

  let persister: Persister;
  try {
    if (deps.persister) {
      persister = deps.persister;
    } else if (args.dryRun) {
      persister = createDryRunPersister(logger);
    } else {
      persister = await createSupabasePersister(config, logger);
    }
  } catch (e) {
    logger.error({
      msg: "persister init failed",
      error: e instanceof Error ? e.message : String(e),
    });
    return 1;
  }

  const now = deps.now ?? (() => new Date());
  const ctx: JobContext = { args, config, client, persister, logger, now };

  let result: JobResult;
  try {
    switch (args.job) {
      case "discover":
        result = await runDiscover(ctx);
        break;
      case "poll":
        result = await runPoll(ctx);
        break;
      case "passes":
        result = await runEnrichPasses(ctx);
        break;
      case "score": {
        const rows = await persister.refreshScores(now());
        result = {
          itemsFetched: rows,
          itemsWritten: rows,
          errors: 0,
        };
        break;
      }
      case "trends":
        result = await runTrends(ctx);
        break;
      case "ip-risk":
        result = await runIpRisk(ctx);
        break;
      case "match":
        result = await runMatch(ctx);
        break;
    }
  } catch (e) {
    logger.error({
      msg: "job failed",
      error: e instanceof Error ? e.message : String(e),
    });
    return 1;
  }

  logger.info({
    msg: "run summary",
    requests: client.stats.requests,
    retries: client.stats.retries,
    items_fetched: result.itemsFetched,
    ...(args.dryRun
      ? { items_would_write: result.itemsWritten }
      : { items_written: result.itemsWritten }),
    errors: result.errors,
    warnings: result.warnings ?? 0,
    dry_run: args.dryRun,
  });

  return result.errors > 0 ? 1 : 0;
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      process.stderr.write(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: "error",
          msg: "ingest worker failed",
          error: err instanceof Error ? err.message : String(err),
        }) + "\n",
      );
      process.exitCode = 1;
    },
  );
}
