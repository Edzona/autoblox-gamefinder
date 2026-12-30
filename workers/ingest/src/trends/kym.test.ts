import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  isPathAllowed,
  parseKymRss,
  fetchKymEntries,
} from "./kym.js";
import { SourceParseError } from "./errors.js";
import { HttpClient, type FetchLike } from "../roblox/client.js";
import { createLogger } from "../lib/logger.js";
import { parseCliArgs } from "../lib/args.js";
import { loadConfig } from "../lib/config.js";
import type { JobContext } from "../roblox/discover.js";
import type { Persister } from "../roblox/persist.js";

// The real knowyourmeme.com/robots.txt (fetched 2026-12-30).
const KYM_ROBOTS = `User-agent: *
Disallow: /comments
Disallow: */comments$
Disallow: */comments.js
Disallow: */editorships
Disallow: /edits
Disallow: */edits$
Disallow: */edits?*$
Disallow: */edits/
Disallow: */embed/
Disallow: */gallery.js
Disallow: /p/
Disallow: */suggestions/new
Disallow: /search
Disallow: /thumbs
Disallow: /users
Disallow: /forums*

Disallow: *gallery_cache_key=
Disallow: *offsetter_id=
Disallow: *spots_shown=
Disallow: *_gl=

Disallow: */photos*?*grid=
Disallow: */photos*?*infinite=
Disallow: */photos*?*list=
Disallow: */photos*?*nsfw=
Disallow: */photos*?*subcultures=
Disallow: */videos*?*list=

Disallow: */page/

Disallow: /user_data.json
Disallow: /login
Disallow: /contact

Sitemap: https://knowyourmeme.com/sitemap.xml
`;

describe("isPathAllowed (KYM robots.txt)", () => {
  it("allows /memes.rss", () => {
    expect(isPathAllowed(KYM_ROBOTS, "/memes.rss")).toBe(true);
  });
  it("disallows /search", () => {
    expect(isPathAllowed(KYM_ROBOTS, "/search")).toBe(false);
  });
  it("disallows /x/comments (wildcard + $ anchor)", () => {
    expect(isPathAllowed(KYM_ROBOTS, "/x/comments")).toBe(false);
  });
  it("disallows /memes/foo/page/2 (*/page/ wildcard)", () => {
    expect(isPathAllowed(KYM_ROBOTS, "/memes/foo/page/2")).toBe(false);
  });
  it("allows /memes/foo and /memes/photos (no rule matches)", () => {
    expect(isPathAllowed(KYM_ROBOTS, "/memes/foo")).toBe(true);
    expect(isPathAllowed(KYM_ROBOTS, "/memes/photos")).toBe(true);
  });
  it("empty robots allows everything", () => {
    expect(isPathAllowed("", "/search")).toBe(true);
  });
  it("allow beats disallow on equal-length match", () => {
    const txt = "User-agent: *\nDisallow: /a\nAllow: /a\n";
    expect(isPathAllowed(txt, "/a")).toBe(true);
  });
  it("honors a specific user-agent group", () => {
    const txt =
      "User-agent: badbot\nDisallow: /\n\nUser-agent: *\nDisallow: /x\n";
    expect(isPathAllowed(txt, "/anything", "badbot")).toBe(false);
    expect(isPathAllowed(txt, "/anything", "otherbot")).toBe(true);
    expect(isPathAllowed(txt, "/x", "otherbot")).toBe(false);
  });
});

const FIXTURE = readFileSync(
  fileURLToPath(new URL("../../test/fixtures/kym_memes.rss", import.meta.url)),
  "utf8",
);

describe("parseKymRss", () => {
  const { entries, warnings } = parseKymRss(
    FIXTURE,
    "https://knowyourmeme.com/memes.rss",
  );

  it("parses all well-formed items", () => {
    expect(entries).toHaveLength(5);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.reason).toContain("<link>");
    expect(warnings[0]!.source).toBe("kym");
  });

  it("decodes entities and ISO-8601 dates", () => {
    const pika = entries.find((e) => e.term === "Pikachu Tax Return")!;
    expect(pika.url).toBe("https://knowyourmeme.com/memes/pikachu-tax-return");
    expect(pika.originDate).toBe("2026-12-29T14:12:00.000Z");
    expect(pika.summary).toContain("Pokémon's Pikachu");
    expect(pika.summary).not.toContain("<");
  });

  it("throws SourceParseError on missing rss/channel", () => {
    expect(() => parseKymRss("<html>nope</html>", "u")).toThrow(
      SourceParseError,
    );
  });
  it("throws SourceParseError on zero items", () => {
    expect(() =>
      parseKymRss("<rss><channel></channel></rss>", "u"),
    ).toThrow(SourceParseError);
  });
  it("warns on unparseable pubDate", () => {
    const xml = `<rss><channel><item>
      <title>T</title><link>http://x</link><pubDate>not a date</pubDate>
      <description>&lt;p&gt;s&lt;/p&gt;</description></item></channel></rss>`;
    const r = parseKymRss(xml, "u");
    expect(r.entries[0]!.originDate).toBeNull();
    expect(r.warnings.some((w) => w.reason.includes("pubDate"))).toBe(true);
  });
  it("supports CDATA sections", () => {
    const xml = `<rss><channel><item>
      <title><![CDATA[Cat Dance]]></title>
      <link><![CDATA[https://knowyourmeme.com/memes/cat-dance]]></link>
      <pubDate><![CDATA[Sat, 20 Dec 2026 07:20:00 -0500]]></pubDate>
      <description><![CDATA[<p>hello world</p>]]></description>
      </item></channel></rss>`;
    const r = parseKymRss(xml, "u");
    expect(r.entries[0]!.term).toBe("Cat Dance");
    expect(r.entries[0]!.summary).toBe("hello world");
  });
});

// --- fetchKymEntries --------------------------------------------------------

const silentLogger = createLogger({}, () => {});

const textRes = (status: number, body = "") =>
  Promise.resolve({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    json: async () => ({}),
    text: async () => body,
  });

function ctxFor(fetch: FetchLike, dryRun: boolean): JobContext {
  return {
    args: parseCliArgs(dryRun ? ["--job=trends", "--dry-run"] : ["--job=trends"]),
    config: loadConfig({}),
    client: new HttpClient({
      fetch,
      sleep: async () => {},
      random: () => 0.5,
      now: () => Date.now(),
      logger: silentLogger,
      timeoutMs: 5000,
      userAgent: "test/1.0",
    }),
    persister: {} as Persister,
    logger: silentLogger,
    now: () => new Date("2026-12-30T00:00:00Z"),
  };
}

describe("fetchKymEntries", () => {
  it("live path: robots + feed → parsed entries", async () => {
    const fetch: FetchLike = (input) => {
      if (input.endsWith("/robots.txt")) return textRes(200, KYM_ROBOTS);
      if (input.endsWith("/memes.rss")) return textRes(200, FIXTURE);
      return textRes(404);
    };
    const r = await fetchKymEntries(ctxFor(fetch, false));
    expect(r.entries).toHaveLength(5);
  });

  it("robots disallow → throws (live)", async () => {
    const fetch: FetchLike = () =>
      textRes(200, "User-agent: *\nDisallow: /\n");
    await expect(fetchKymEntries(ctxFor(fetch, false))).rejects.toThrow(
      SourceParseError,
    );
  });

  it("dry-run falls back to the bundled fixture on live failure", async () => {
    const fetch: FetchLike = () => textRes(500);
    const r = await fetchKymEntries(ctxFor(fetch, true));
    expect(r.entries.length).toBeGreaterThan(0);
    expect(
      r.warnings.some((w) => w.reason.includes("fixture_fallback")),
    ).toBe(true);
  });

  it("live mode never uses the fixture", async () => {
    const fetch: FetchLike = () => textRes(500);
    await expect(fetchKymEntries(ctxFor(fetch, false))).rejects.toThrow();
  });
});
