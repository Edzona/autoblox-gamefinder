import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { JobContext } from "../roblox/discover.js";
import { SourceParseError, type SourceWarning } from "./errors.js";

const KYM_HOST = "knowyourmeme.com";
const ROBOTS_URL = `https://${KYM_HOST}/robots.txt`;
const FEED_URL = `https://${KYM_HOST}/memes.rss`;
const FEED_PATH = "/memes.rss";
const FIXTURE_PATH = fileURLToPath(
  new URL("../../test/fixtures/kym_memes.rss", import.meta.url),
);

export interface KymEntry {
  term: string;
  // KYM's "originDate" is the entry's publish date (RSS <pubDate>) rendered
  // as an ISO string; null when the feed date cannot be parsed.
  originDate: string | null;
  summary: string | null;
  url: string;
}

// ---------------------------------------------------------------------------
// robots.txt
// ---------------------------------------------------------------------------

interface RobotsRule {
  allow: boolean;
  pattern: string;
  regex: RegExp;
}

interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
}

function ruleToRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const escaped = body
    .replace(/[.*+?^${}()|[\]\\]/g, (m) => (m === "*" ? ".*" : `\\${m}`));
  return new RegExp(`^${escaped}${anchored ? "$" : ""}`);
}

export function parseRobots(robotsTxt: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let sawAgent = false;
  for (const raw of robotsTxt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (line === "") continue;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (field === "user-agent") {
      // consecutive User-agent lines accumulate into the same group; a
      // User-agent line after any rule starts a new group
      if (!current || !sawAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      sawAgent = true;
      current.agents.push(value.toLowerCase());
    } else if (field === "disallow" || field === "allow") {
      if (!current) continue;
      sawAgent = false;
      if (field === "disallow" && value === "") continue; // empty Disallow = allow all
      current.rules.push({
        allow: field === "allow",
        pattern: value,
        regex: ruleToRegex(value),
      });
    } else {
      sawAgent = false;
    }
  }
  return groups;
}

// RFC 9309 matching: pick the group for `ua` (falling back to "*"), then the
// longest matching rule wins; Allow beats Disallow on equal length.
export function isPathAllowed(
  robotsTxt: string,
  path: string,
  ua = "*",
): boolean {
  const groups = parseRobots(robotsTxt);
  const uaL = ua.toLowerCase();
  const group =
    groups.find((g) => g.agents.includes(uaL)) ??
    groups.find((g) => g.agents.includes("*"));
  if (!group) return true;
  let best: RobotsRule | null = null;
  for (const rule of group.rules) {
    if (!rule.regex.test(path)) continue;
    if (
      best === null ||
      rule.pattern.length > best.pattern.length ||
      (rule.pattern.length === best.pattern.length && rule.allow)
    ) {
      best = rule;
    }
  }
  return best === null || best.allow;
}

// ---------------------------------------------------------------------------
// RSS parsing (regex/string only — no new deps; CDATA-aware)
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  eacute: "é",
  egrave: "è",
  agrave: "à",
  ccedil: "ç",
  ntilde: "ñ",
  uuml: "ü",
  ouml: "ö",
  auml: "ä",
  iacute: "í",
  oacute: "ó",
  aacute: "á",
  uacute: "ú",
  copy: "©",
  reg: "®",
  trade: "™",
  middot: "·",
  laquo: "«",
  raquo: "»",
  times: "×",
  divide: "÷",
};

export function decodeEntities(s: string): string {
  return s.replace(
    /&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g,
    (m, name: string) => {
      if (name.startsWith("#x") || name.startsWith("#X")) {
        const cp = parseInt(name.slice(2), 16);
        return Number.isNaN(cp) ? m : String.fromCodePoint(cp);
      }
      if (name.startsWith("#")) {
        const cp = parseInt(name.slice(1), 10);
        return Number.isNaN(cp) ? m : String.fromCodePoint(cp);
      }
      return ENTITIES[name] ?? m;
    },
  );
}

function stripCdata(s: string): string {
  const m = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(s);
  return m ? m[1]! : s;
}

function tagContent(item: string, tag: string): string | null {
  const re = new RegExp(
    `<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`,
    "i",
  );
  const m = re.exec(item);
  if (!m) return null;
  return stripCdata(m[1]!);
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, " ");
}

function firstParagraphSummary(descriptionHtml: string): string | null {
  const decoded = decodeEntities(descriptionHtml);
  const m = /<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/i.exec(decoded);
  if (!m) return null;
  const text = decodeEntities(stripTags(m[1]!))
    .replace(/\s+/g, " ")
    .trim();
  if (text === "") return null;
  return text.slice(0, 500);
}

export function parseKymRss(
  xml: string,
  url: string,
): { entries: KymEntry[]; warnings: SourceWarning[] } {
  const warn = (reason: string, item?: unknown): SourceWarning => ({
    source: "kym",
    url,
    reason,
    item,
  });

  if (!/<rss[\s>]/i.test(xml) || !/<channel[\s>]/i.test(xml)) {
    throw new SourceParseError(
      "kym",
      url,
      "no <rss>/<channel> element; feed structure changed",
    );
  }
  const items = [...xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi)].map(
    (m) => m[1]!,
  );
  if (items.length === 0) {
    throw new SourceParseError("kym", url, "channel has zero <item> elements");
  }

  const entries: KymEntry[] = [];
  const warnings: SourceWarning[] = [];
  for (const item of items) {
    const rawTitle = tagContent(item, "title");
    const rawLink = tagContent(item, "link");
    const term = rawTitle === null ? "" : decodeEntities(rawTitle).trim();
    const link = rawLink === null ? "" : decodeEntities(rawLink).trim();
    if (term === "" || link === "") {
      warnings.push(
        warn(
          term === "" ? "item missing <title>" : "item missing <link>",
          rawTitle ?? rawLink ?? item.slice(0, 200),
        ),
      );
      continue;
    }
    const rawPub = tagContent(item, "pubDate");
    let originDate: string | null = null;
    if (rawPub !== null) {
      const t = Date.parse(rawPub.trim());
      if (Number.isNaN(t)) {
        warnings.push(warn("unparseable <pubDate>", rawPub.trim()));
      } else {
        originDate = new Date(t).toISOString();
      }
    } else {
      warnings.push(warn("item missing <pubDate>", term));
    }
    const rawDesc = tagContent(item, "description");
    const summary =
      rawDesc === null ? null : firstParagraphSummary(rawDesc);
    entries.push({ term, originDate, summary, url: link });
  }
  return { entries, warnings };
}

// ---------------------------------------------------------------------------
// fetch
// ---------------------------------------------------------------------------

export async function fetchKymEntries(
  ctx: JobContext,
): Promise<{ entries: KymEntry[]; warnings: SourceWarning[] }> {
  const { client, args, logger } = ctx;

  const live = async () => {
    const robots = await client.getText(ROBOTS_URL);
    if (!robots.ok) {
      throw new SourceParseError(
        "kym",
        ROBOTS_URL,
        `robots.txt fetch failed (status ${robots.status ?? "network"})`,
        "robots_fetch_failed",
      );
    }
    if (!isPathAllowed(robots.data, FEED_PATH)) {
      throw new SourceParseError(
        "kym",
        FEED_URL,
        "robots.txt disallows /memes.rss",
        "robots_disallow",
      );
    }
    const feed = await client.getText(FEED_URL);
    if (!feed.ok) {
      throw new SourceParseError(
        "kym",
        FEED_URL,
        `memes.rss fetch failed (status ${feed.status ?? "network"})`,
        "feed_fetch_failed",
      );
    }
    return parseKymRss(feed.data, FEED_URL);
  };

  try {
    return await live();
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (!args.dryRun) throw e;
    // Offline escape hatch for dry-run only: replay a bundled synthetic feed.
    logger.warn({
      msg: "kym live fetch failed; using bundled fixture",
      source: "kym",
      reason,
    });
    const xml = readFileSync(FIXTURE_PATH, "utf8");
    const parsed = parseKymRss(xml, `fixture:${FIXTURE_PATH}`);
    return {
      entries: parsed.entries,
      warnings: [
        {
          source: "kym",
          url: FEED_URL,
          reason: `live_fetch_failed_fixture_fallback: ${reason}`,
        },
        ...parsed.warnings,
      ],
    };
  }
}
