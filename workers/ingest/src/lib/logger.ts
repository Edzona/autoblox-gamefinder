export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogFields {
  msg: string;
  [key: string]: unknown;
}

function write(level: LogLevel, fields: LogFields): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    ...fields,
  });
  if (level === "warn" || level === "error") {
    process.stderr.write(line + "\n");
  } else {
    process.stdout.write(line + "\n");
  }
}

export const logger = {
  debug: (fields: LogFields) => write("debug", fields),
  info: (fields: LogFields) => write("info", fields),
  warn: (fields: LogFields) => write("warn", fields),
  error: (fields: LogFields) => write("error", fields),
};
