import { listMessagesPage } from "../api.js";
import { type Command, limit, parse, usage } from "../context.js";
import { compactMessageSummary, resolveFolder, withReadSession } from "../read.js";

const PAGE_SIZE = 250;
const MAX_SCANNED = 500;
const MAX_QUERY = 200;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u;
const FIND_USAGE =
  "Usage: clerkhand-outlook find [query] [--folder F] [--from S] [--unread] [--since YYYY-MM-DD] [--limit N]";

type Summary = ReturnType<typeof compactMessageSummary>;

function normalize(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function parseSince(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const text = value.trim();
  const epoch = Date.parse(DATE_ONLY.test(text) ? `${text}T00:00:00.000Z` : text);
  if (Number.isNaN(epoch)) {
    throw usage("--since must be a valid ISO date such as YYYY-MM-DD.");
  }
  return epoch;
}

function parseFindOptions(args: string[]) {
  const { values, positionals } = parse(args, {
    allowPositionals: true,
    options: {
      folder: { type: "string" },
      from: { type: "string" },
      unread: { type: "boolean" },
      since: { type: "string" },
      limit: { type: "string" },
    },
  });
  const query = normalize(positionals.join(" "));
  const fromNeedle = normalize(values.from ?? "");
  const since = parseSince(values.since);
  const unreadOnly = values.unread ?? false;
  const hasFilter = Boolean(query || fromNeedle || unreadOnly) || since !== undefined;
  if (!hasFilter || query.length > MAX_QUERY || fromNeedle.length > MAX_QUERY) {
    throw usage(FIND_USAGE);
  }
  return {
    folder: values.folder,
    words: query ? query.split(" ") : [],
    fromNeedle,
    since,
    unreadOnly,
    maxMatches: limit(values.limit),
  };
}

function matchesCriteria(summary: Summary, fromNeedle: string, words: string[]): boolean {
  if (fromNeedle && !normalize(`${summary.from.name} ${summary.from.email}`).includes(fromNeedle)) {
    return false;
  }
  if (words.length === 0) {
    return true;
  }
  const haystack = normalize(
    `${summary.subject} ${summary.preview} ${summary.from.name} ${summary.from.email} ${summary.to}`,
  );
  return words.every((word) => haystack.includes(word));
}

function isBeforeSince(summary: Summary, since: number | undefined): boolean {
  if (since === undefined || !summary.receivedAt) {
    return false;
  }
  const received = Date.parse(summary.receivedAt);
  return Number.isFinite(received) && received < since;
}

function scanPage(items: unknown[], opts: ReturnType<typeof parseFindOptions>) {
  const matched: Summary[] = [];
  for (const raw of items) {
    const summary = compactMessageSummary(raw);
    if (isBeforeSince(summary, opts.since)) {
      return { matched, stoppedEarly: true };
    }
    if (matchesCriteria(summary, opts.fromNeedle, opts.words)) {
      matched.push(summary);
    }
  }
  return { matched, stoppedEarly: false };
}

/**
 * Scans up to the newest 500 messages in a folder without creating server-side search folders.
 * Reports `partial: true` when older messages remain unscanned.
 */
export const find: Command = (args, ctx) => {
  const opts = parseFindOptions(args);
  return withReadSession(ctx, async (session) => {
    const { folderId, label } = await resolveFolder(ctx.fetch, session, opts.folder);
    const matches: Summary[] = [];
    let offset = 0;
    let scanned = 0;
    let partial = false;
    while (scanned < MAX_SCANNED) {
      const page = await listMessagesPage(ctx.fetch, session, {
        folder: folderId,
        offset,
        max: Math.min(PAGE_SIZE, MAX_SCANNED - scanned),
        filter: opts.unreadOnly ? "Unread" : "All",
      });
      scanned += page.items.length;
      const { matched, stoppedEarly } = scanPage(page.items, opts);
      matches.push(...matched);
      offset = page.nextOffset;
      if (stoppedEarly || page.includesLast || page.items.length === 0) {
        break;
      }
      partial = scanned >= MAX_SCANNED;
    }
    return {
      folder: label,
      matches: matches.slice(0, opts.maxMatches),
      scanned,
      truncated: matches.length > opts.maxMatches,
      partial,
    };
  });
};
