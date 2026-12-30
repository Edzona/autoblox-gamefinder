export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogFields {
  msg: string;
  [key: string]: unknown;
}

export interface LoggerBaseFields {
  run_id?: string;
  job?: string;
  dry_run?: boolean;
  [key: string]: unknown;
}

export type LogSink = (level: LogLevel, line: string) => void;

const defaultSink: LogSink = (level, line) => {
  if (level === "warn" || level === "error") {
    process.stderr.write(line + "\n");
  } else {
    process.stdout.write(line + "\n");
  }
};

export interface Logger {
  debug: (fields: LogFields) => void;
  info: (fields: LogFields) => void;
  warn: (fields: LogFields) => void;
  error: (fields: LogFields) => void;
}

export function createLogger(
  base: LoggerBaseFields = {},
  sink: LogSink = defaultSink,
): Logger {
  const write = (level: LogLevel, fields: LogFields): void => {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      ...base,
      ...fields,
    });
    sink(level, line);
  };
  return {
    debug: (fields) => write("debug", fields),
    info: (fields) => write("info", fields),
    warn: (fields) => write("warn", fields),
    error: (fields) => write("error", fields),
  };
}

export const logger: Logger = createLogger();
