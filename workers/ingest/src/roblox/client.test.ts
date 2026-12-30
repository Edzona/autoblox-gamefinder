import { describe, expect, it } from "vitest";
import {
  backoffDelayMs,
  chunk,
  HttpClient,
  isRetryableStatus,
  parseRetryAfter,
  type FetchLike,
} from "./client.js";
import { clampBatchSize } from "../lib/config.js";
import { createLogger, type LogLevel } from "../lib/logger.js";

const silentLogger = createLogger({}, () => {});

const res = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  Promise.resolve({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  });

describe("chunk", () => {
  it("empty input", () => {
    expect(chunk([], 50)).toEqual([]);
  });
  it("exact multiple", () => {
    expect(chunk([1, 2, 3, 4], 2)).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });
  it("remainder", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe("backoffDelayMs", () => {
  it("attempt 0 bounded by base", () => {
    expect(backoffDelayMs(0, () => 0.5, { baseDelayMs: 1000 })).toBe(500);
  });
  it("attempt grows exponentially", () => {
    expect(backoffDelayMs(3, () => 1, { baseDelayMs: 1000 })).toBe(8000);
  });
  it("capped", () => {
    expect(
      backoffDelayMs(10, () => 1, { baseDelayMs: 1000, capDelayMs: 60_000 }),
    ).toBe(60_000);
  });
  it("random 0 → 0", () => {
    expect(backoffDelayMs(0, () => 0)).toBe(0);
  });
});

describe("isRetryableStatus", () => {
  it("retries 429 and 5xx", () => {
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(500)).toBe(true);
    expect(isRetryableStatus(599)).toBe(true);
  });
  it("does not retry other statuses", () => {
    for (const s of [200, 400, 401, 403, 404, 422]) {
      expect(isRetryableStatus(s)).toBe(false);
    }
  });
});

describe("parseRetryAfter", () => {
  it("seconds", () => {
    expect(parseRetryAfter("30", 0)).toBe(30_000);
  });
  it("HTTP-date", () => {
    const now = Date.parse("2026-12-28T00:00:00Z");
    expect(
      parseRetryAfter("Mon, 28 Dec 2026 00:00:30 GMT", now),
    ).toBe(30_000);
  });
  it("past HTTP-date clamps to 0", () => {
    const now = Date.parse("2026-12-28T00:01:00Z");
    expect(parseRetryAfter("Mon, 28 Dec 2026 00:00:30 GMT", now)).toBe(0);
  });
  it("garbage / null → null", () => {
    expect(parseRetryAfter("soon-ish", 0)).toBeNull();
    expect(parseRetryAfter(null, 0)).toBeNull();
    expect(parseRetryAfter("", 0)).toBeNull();
  });
});

describe("clampBatchSize", () => {
  it("clamps to [50,100]", () => {
    expect(clampBatchSize(10)).toBe(50);
    expect(clampBatchSize(50)).toBe(50);
    expect(clampBatchSize(75)).toBe(75);
    expect(clampBatchSize(200)).toBe(100);
    expect(clampBatchSize(NaN)).toBe(50);
  });
});

describe("HttpClient", () => {
  const deps = (fetch: FetchLike, sleeps: number[] = []) => ({
    fetch,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
    now: () => 0,
    logger: silentLogger,
    timeoutMs: 10_000,
    userAgent: "test/1.0",
    minIntervalMs: 0,
  });
  const okGuard = (v: unknown): v is { ok: true } =>
    typeof v === "object" && v !== null;

  it("retries 503 then succeeds on 200", async () => {
    let calls = 0;
    const fetch: FetchLike = () => {
      calls++;
      return res(calls === 1 ? 503 : 200, { ok: true });
    };
    const sleeps: number[] = [];
    const c = new HttpClient(deps(fetch, sleeps));
    const r = await c.getJson("https://x.test/a", okGuard);
    expect(r.ok).toBe(true);
    expect(calls).toBe(2);
    expect(c.stats.retries).toBe(1);
    expect(sleeps.length).toBe(1);
  });

  it("does not retry 404", async () => {
    let calls = 0;
    const fetch: FetchLike = () => {
      calls++;
      return res(404, { errors: [] });
    };
    const c = new HttpClient(deps(fetch));
    const r = await c.getJson("https://x.test/a", okGuard);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(404);
    expect(calls).toBe(1);
    expect(c.stats.retries).toBe(0);
  });

  it("honors Retry-After as max(retryAfter, computed)", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const fetch: FetchLike = () => {
      calls++;
      return calls === 1
        ? res(429, {}, { "retry-after": "5" })
        : res(200, { ok: true });
    };
    const c = new HttpClient(deps(fetch, sleeps));
    await c.getJson("https://x.test/a", okGuard);
    // computed = 0.5*1000=500; retryAfter=5000 → 5000
    expect(sleeps).toEqual([5000]);
  });

  it("timeout / network error counts as retryable", async () => {
    let calls = 0;
    const fetch: FetchLike = () => {
      calls++;
      if (calls === 1) return Promise.reject(new Error("network down"));
      return res(200, { ok: true });
    };
    const c = new HttpClient(deps(fetch));
    const r = await c.getJson("https://x.test/a", okGuard);
    expect(r.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("gives up after maxRetries", async () => {
    const fetch: FetchLike = () => res(503);
    const c = new HttpClient({ ...deps(fetch), maxRetries: 2 });
    const r = await c.getJson("https://x.test/a", okGuard);
    expect(r.ok).toBe(false);
    expect(c.stats.retries).toBe(2);
    expect(c.stats.errors).toBe(1);
  });

  it("returns failure when validation guard fails", async () => {
    const fetch: FetchLike = () => res(200, { unexpected: 1 });
    const strictGuard = (v: unknown): v is { want: number } =>
      typeof v === "object" && v !== null && "want" in v;
    const c = new HttpClient(deps(fetch));
    const r = await c.getJson("https://x.test/a", strictGuard);
    expect(r.ok).toBe(false);
  });

  it("getText returns raw text", async () => {
    const fetch: FetchLike = () => res(200, "<rss>hi</rss>");
    const c = new HttpClient(deps(fetch));
    const r = await c.getText("https://x.test/feed.rss");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data).toBe("<rss>hi</rss>");
  });

  it("postJson sends method, body and merged headers", async () => {
    let seen: { method?: string; key?: string; body?: string; ua?: string } = {};
    const fetch: FetchLike = (_input, init) => {
      seen = {
        method: init?.method,
        key: init?.headers?.["x-goog-api-key"],
        body: init?.body,
        ua: init?.headers?.["User-Agent"],
      };
      return res(200, { ok: true });
    };
    const c = new HttpClient(deps(fetch));
    const r = await c.postJson(
      "https://x.test/api",
      { a: 1 },
      (v): v is { ok: true } => typeof v === "object" && v !== null,
      { headers: { "x-goog-api-key": "k" } },
    );
    expect(r.ok).toBe(true);
    expect(seen.method).toBe("POST");
    expect(seen.key).toBe("k");
    expect(seen.body).toBe('{"a":1}');
    expect(seen.ua).toBe("test/1.0");
  });

  it("per-host min interval override spaces requests to that host", async () => {
    let clock = 10_000;
    const sleeps: number[] = [];
    const fetch: FetchLike = () => res(200, { ok: true });
    const c = new HttpClient({
      fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      random: () => 0.5,
      now: () => clock,
      logger: silentLogger,
      timeoutMs: 10_000,
      userAgent: "test/1.0",
      minIntervalMs: 250,
      hostMinIntervalMs: { "knowyourmeme.com": 2000 },
    });
    const guard = (v: unknown): v is object => typeof v === "object" && v !== null;
    await c.getJson("https://knowyourmeme.com/robots.txt", guard);
    await c.getJson("https://knowyourmeme.com/memes.rss", guard);
    // second request waited the full 2000ms for the KYM host
    expect(sleeps).toEqual([2000]);
    // a different host uses the default 250ms interval
    await c.getJson("https://x.test/a", guard);
    await c.getJson("https://x.test/b", guard);
    expect(sleeps).toEqual([2000, 250]);
  });
});
