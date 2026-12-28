import { parseArgs } from "node:util";

export interface CliArgs {
  dryRun: boolean;
  job?: string;
  help: boolean;
}

export function parseCliArgs(argv: string[] = process.argv.slice(2)): CliArgs {
  const { values } = parseArgs({
    args: argv,
    options: {
      "dry-run": { type: "boolean", default: false },
      job: { type: "string" },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });

  const args: CliArgs = {
    dryRun: values["dry-run"] ?? false,
    help: values.help ?? false,
  };
  if (values.job !== undefined) {
    args.job = values.job;
  }
  return args;
}
