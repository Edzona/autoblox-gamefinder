import type { Logger } from "../lib/logger.js";
import { clampBatchSize } from "../lib/config.js";

export { clampBatchSize };

export function chunk<T>(items: T[], size: number): T[][] {
  if (size <= 0) throw new Error("chunk size must be > 0");
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export interface BackoffOpts {
  baseDelayMs?: number;
  capDelayMs?: number;
}

export function backoffDelayMs(
  attempt: number,
  random: () => number,
  opts: BackoffOpts = {},
): number {
  const base = opts.baseDelayMs ?? 1000;
  const cap = opts.capDelayMs ?? 60_000;
  const upper = Math.min(cap, base * 2 ** attempt);
  return random() * upper;
}

export function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

export function parseRetryAfter(
  header: string | null,
  nowMs: number,
): number | null {
  if (header === null) return null;
  const trimmed = header.trim();
  if (trimmed === "") return null;
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }
  const date = Date.parse(trimmed);
  if (!Number.isNaN(date)) {
    return Math.max(0, date - nowMs);
  }
  return null;
}

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface HttpClientDeps {
  fetch: FetchLike;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  now: () => number;
  logger: Logger;
  timeoutMs: number;
  userAgent: string;
  minIntervalMs?: number;
  // Per-host overrides of minIntervalMs (keyed on URL host, e.g.
  // "knowyourmeme.com": 2000).
  hostMinIntervalMs?: Record<string, number>;
  maxConcurrencyPerHost?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  capDelayMs?: number;
}

export interface ClientStats {
  requests: number;
  retries: number;
  errors: number;
}

export type GetJsonResult<T> =
  | { ok: true; data: T; status: number }
  | { ok: false; status: number | null; body: unknown; error?: string };

type RequestResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; status: number | null; body: unknown; error?: string };

interface HostState {
  inFlight: number;
  lastStart: number;
  chain: Promise<void>;
}

export class HttpClient {
  readonly stats: ClientStats = { requests: 0, retries: 0, errors: 0 };
  private readonly deps: Required<Omit<HttpClientDeps, "logger">> & {
    logger: Logger;
  };
  private readonly hosts = new Map<string, HostState>();

  constructor(deps: HttpClientDeps) {
    this.deps = {
      minIntervalMs: 250,
      hostMinIntervalMs: {},
      maxConcurrencyPerHost: 2,
      maxRetries: 5,
      baseDelayMs: 1000,
      capDelayMs: 60_000,
      ...deps,
    };
  }

  private hostState(host: string): HostState {
    let s = this.hosts.get(host);
    if (!s) {
      s = { inFlight: 0, lastStart: 0, chain: Promise.resolve() };
      this.hosts.set(host, s);
    }
    return s;
  }

  private minIntervalFor(host: string): number {
    return this.deps.hostMinIntervalMs[host] ?? this.deps.minIntervalMs;
  }

  // Serializes start-times per host; resolves when this request may start.
  private async acquireStartSlot(host: string): Promise<() => void> {
    const s = this.hostState(host);
    const d = this.deps;
    const run = async (): Promise<() => void> => {
      while (s.inFlight >= d.maxConcurrencyPerHost) {
        await new Promise((r) => setTimeout(r, 10));
      }
      const wait = this.minIntervalFor(host) - (d.now() - s.lastStart);
      if (wait > 0) await d.sleep(wait);
      s.inFlight++;
      s.lastStart = d.now();
      return () => {
        s.inFlight--;
      };
    };
    const slot = s.chain.then(run, run);
    s.chain = slot.then(
      () => undefined,
      () => undefined,
    );
    return slot;
  }

  // One retry loop shared by GET/POST and json/text bodies. Never logs
  // query strings, request headers, or request bodies — host + path only.
  private async request(
    url: string,
    init: {
      method: "GET" | "POST";
      headers?: Record<string, string>;
      body?: string;
    },
    parse: "json" | "text",
    opts: { batchSize?: number } = {},
  ): Promise<RequestResult> {
    const d = this.deps;
    const u = new URL(url);
    const host = u.host;
    const path = u.pathname;
    let lastStatus: number | null = null;
    let lastBody: unknown = null;
    let lastError: string | undefined;

    for (let attempt = 0; attempt <= d.maxRetries; attempt++) {
      const release = await this.acquireStartSlot(host);
      const started = d.now();
      let status: number | null = null;
      let retryable = false;
      let body: unknown = null;
      let retryAfterMs: number | null = null;
      let error: string | undefined;
      try {
        const res = await d.fetch(url, {
          method: init.method,
          headers: { "User-Agent": d.userAgent, ...init.headers },
          body: init.body,
          signal: AbortSignal.timeout(d.timeoutMs),
        });
        status = res.status;
        lastStatus = status;
        try {
          body = parse === "text" ? await res.text() : await res.json();
          lastBody = body;
        } catch {
          body = null;
        }
        if (res.ok) {
          const durationMs = d.now() - started;
          this.stats.requests++;
          d.logger.info({
            msg: "http request",
            host,
            path,
            status,
            attempt,
            duration_ms: durationMs,
            batch_size: opts.batchSize ?? null,
          });
          return { ok: true, status, body };
        }
        retryable = isRetryableStatus(status);
        retryAfterMs = parseRetryAfter(
          res.headers.get("retry-after"),
          d.now(),
        );
      } catch (e) {
        // network error or timeout → retryable
        retryable = true;
        error = e instanceof Error ? e.message : String(e);
        lastError = error;
      } finally {
        release();
      }

      const durationMs = d.now() - started;
      this.stats.requests++;
      d.logger.info({
        msg: "http request",
        host,
        path,
        status,
        attempt,
        duration_ms: durationMs,
        batch_size: opts.batchSize ?? null,
      });

      if (!retryable) {
        d.logger.warn({
          msg: "non-retryable http status",
          host,
          path,
          status,
        });
        this.stats.errors++;
        return { ok: false, status, body };
      }

      if (attempt >= d.maxRetries) break;

      this.stats.retries++;
      const computed = backoffDelayMs(attempt, d.random, {
        baseDelayMs: d.baseDelayMs,
        capDelayMs: d.capDelayMs,
      });
      const delay =
        retryAfterMs !== null ? Math.max(retryAfterMs, computed) : computed;
      await d.sleep(delay);
    }

    this.stats.errors++;
    this.deps.logger.error({
      msg: "request failed after retries",
      host,
      path,
      status: lastStatus,
      error: lastError,
    });
    return { ok: false, status: lastStatus, body: lastBody, error: lastError };
  }

  async getJson<T>(
    url: string,
    guard: (v: unknown) => v is T,
    opts: { batchSize?: number } = {},
  ): Promise<GetJsonResult<T>> {
    const res = await this.request(url, { method: "GET" }, "json", opts);
    if (!res.ok) return res;
    if (guard(res.body)) {
      return { ok: true, data: res.body, status: res.status };
    }
    const u = new URL(url);
    this.deps.logger.warn({
      msg: "response failed validation",
      host: u.host,
      path: u.pathname,
      status: res.status,
    });
    this.stats.errors++;
    return { ok: false, status: res.status, body: res.body };
  }

  async getText(
    url: string,
    opts: { batchSize?: number } = {},
  ): Promise<GetJsonResult<string>> {
    const res = await this.request(url, { method: "GET" }, "text", opts);
    if (!res.ok) return res;
    if (typeof res.body !== "string") {
      const u = new URL(url);
      this.deps.logger.warn({
        msg: "response failed validation",
        host: u.host,
        path: u.pathname,
        status: res.status,
      });
      this.stats.errors++;
      return { ok: false, status: res.status, body: res.body };
    }
    return { ok: true, data: res.body, status: res.status };
  }

  async postJson<T>(
    url: string,
    body: unknown,
    guard: (v: unknown) => v is T,
    opts: { headers?: Record<string, string>; batchSize?: number } = {},
  ): Promise<GetJsonResult<T>> {
    const res = await this.request(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...opts.headers },
        body: JSON.stringify(body),
      },
      "json",
      { batchSize: opts.batchSize },
    );
    if (!res.ok) return res;
    if (guard(res.body)) {
      return { ok: true, data: res.body, status: res.status };
    }
    const u = new URL(url);
    this.deps.logger.warn({
      msg: "response failed validation",
      host: u.host,
      path: u.pathname,
      status: res.status,
    });
    this.stats.errors++;
    return { ok: false, status: res.status, body: res.body };
  }
}
