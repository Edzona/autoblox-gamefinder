import { parseCliArgs } from "./lib/args.js";
import { logger } from "./lib/logger.js";

const JOBS: Record<string, () => Promise<void> | void> = {};

async function main(): Promise<void> {
  const args = parseCliArgs();

  if (args.help) {
    process.stdout.write(
      "Usage: ingest [--dry-run] [--job <name>] [--help]\n",
    );
    return;
  }

  logger.info({
    msg: "ingest worker started",
    dryRun: args.dryRun,
    job: args.job ?? null,
  });

  const job = args.job ? JOBS[args.job] : undefined;
  if (!job) {
    logger.warn({ msg: "no jobs registered (Wave 0 scaffold)" });
    return;
  }

  await job();
}

main().catch((err: unknown) => {
  logger.error({
    msg: "ingest worker failed",
    error: err instanceof Error ? err.message : String(err),
  });
  process.exitCode = 1;
});
