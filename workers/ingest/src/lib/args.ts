import { parseArgs } from "node:util";

export const JOBS = [
  "discover",
  "poll",
  "passes",
  "score",
  "trends",
  "match",
  "ip-risk",
] as const;
export type JobName = (typeof JOBS)[number];

export interface CliArgs {
  dryRun: boolean;
  job?: JobName;
  help: boolean;
  limit?: number;
  placeIds?: string[];
  keywords?: string[];
  universeIds?: string[];
  fixture?: string;
}

function splitCommaList(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export class ArgError extends Error {}

export function parseCliArgs(argv: string[] = process.argv.slice(2)): CliArgs {
  const { values } = parseArgs({
    args: argv,
    options: {
      "dry-run": { type: "boolean", default: false },
      job: { type: "string" },
      help: { type: "boolean", default: false },
      limit: { type: "string" },
      "place-ids": { type: "string" },
      keywords: { type: "string" },
      "universe-ids": { type: "string" },
      fixture: { type: "string" },
    },
    strict: true,
  });

  const args: CliArgs = {
    dryRun: values["dry-run"] ?? false,
    help: values.help ?? false,
    placeIds: splitCommaList(values["place-ids"]),
    keywords: splitCommaList(values.keywords),
    universeIds: splitCommaList(values["universe-ids"]),
  };

  if (values.job !== undefined) {
    if (!(JOBS as readonly string[]).includes(values.job)) {
      throw new ArgError(
        `invalid --job "${values.job}"; expected one of: ${JOBS.join(", ")}`,
      );
    }
    args.job = values.job as JobName;
  }

  if (values.limit !== undefined) {
    const limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new ArgError(`invalid --limit "${values.limit}"; expected a positive integer`);
    }
    args.limit = limit;
  }

  if (values.fixture !== undefined) {
    args.fixture = values.fixture;
  }

  return args;
}
