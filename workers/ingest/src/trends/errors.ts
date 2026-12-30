// Thrown when a source changes shape so badly that parsing cannot proceed
// (missing <rss>/<channel>, zero <item>s, robots.txt disallows the feed).
// Per-item problems are NOT errors: they produce a SourceWarning instead.
export class SourceParseError extends Error {
  readonly source: string;
  readonly url: string;
  readonly detail?: string;

  constructor(source: string, url: string, message: string, detail?: string) {
    super(message);
    this.name = "SourceParseError";
    this.source = source;
    this.url = url;
    this.detail = detail;
  }
}

export interface SourceWarning {
  source: string;
  url: string;
  reason: string;
  item?: unknown;
}
