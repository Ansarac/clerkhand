import { ClerkhandError } from "@clerkhand/core";
import { listMessages } from "../api.js";
import { type Command, type Context, parse, usage } from "../context.js";
import { compactMessages, fromUser, withReadSession } from "../read.js";
import { record } from "../storage.js";
import { chatTarget } from "./read.js";

const USAGE = "Usage: clerkhand-teams wait <chat-id> [--after MESSAGE-ID] [--timeout MINUTES]";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Poll interval by time since the chat's newest message: hot chats are polled more often. */
const HOT_SECONDS = 15;
const HOT_MINUTES = 5;
const WARM_MINUTES = 30;
const COLD_MINUTES = 5;
const MAX_BACKOFF_MINUTES = 15;
const MAX_INTERVAL = MAX_BACKOFF_MINUTES * MINUTE;
const DEFAULT_TIMEOUT = 60;
const MAX_TIMEOUT = 1440;
const MAX_MESSAGES = 50;

/**
 * Blocks until someone else writes in the chat after message `--after` (default: the newest one
 * when waiting starts), then returns those messages. Polls with GET requests only, more often while
 * the chat is active (see `interval`); transient Teams errors back off, other errors end the wait.
 */
export const wait: Command = async (args, ctx) => {
  const { chatId, minutes, after: start } = options(args);
  let after = start;
  const deadline = ctx.now() + minutes * MINUTE;
  let delay = MINUTE;
  let lastError: ClerkhandError | undefined;
  while (true) {
    try {
      const result = await poll(ctx, chatId, after);
      if (result.replies.length > 0) {
        return {
          chatId,
          after: String(result.after),
          ...compactMessages(result.replies, MAX_MESSAGES),
        };
      }
      ({ after } = result);
      delay = interval(ctx.now() - result.latest);
      lastError = undefined;
    } catch (error) {
      // Network failures and HTTP errors (teams_error) are retried; anything else is final.
      if (!(error instanceof ClerkhandError) || error.code !== "teams_error") {
        throw error;
      }
      lastError = error;
      delay = Math.min(delay * 2, MAX_INTERVAL);
    }
    const remaining = deadline - ctx.now();
    if (remaining <= 0) {
      throw lastError ?? timeout(after);
    }
    await ctx.sleep(Math.min(delay, remaining));
  }
};

function options(args: string[]) {
  const { values, positionals } = parse(args, {
    allowPositionals: true,
    options: { after: { type: "string" }, timeout: { type: "string" } },
  });
  const [target] = positionals;
  if (positionals.length !== 1 || !target) {
    throw usage(USAGE);
  }
  if (target === "self") {
    throw usage("Only others' messages end a wait, and nobody else writes in self.");
  }
  const chatId = chatTarget(target);
  const minutes = values.timeout === undefined ? DEFAULT_TIMEOUT : Number(values.timeout);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_TIMEOUT) {
    throw usage("Timeout must be an integer number of minutes from 1 to 1440.");
  }
  const after = values.after === undefined ? undefined : Number(values.after);
  if (after !== undefined && !(Number.isSafeInteger(after) && after >= 0)) {
    throw usage("--after must be a message ID from read.");
  }
  return { chatId, minutes, after };
}

/** Messages from others after `after`; without `after`, the newest message becomes the start. */
async function poll(ctx: Context, chatId: string, after: number | undefined) {
  const { messages, userId } = await withReadSession(ctx, async (session) => ({
    messages: await listMessages(ctx.fetch, session, chatId, MAX_MESSAGES + 1),
    userId: session.userId,
  }));
  const id = (message: unknown) => {
    const n = Number(record(message)["id"]);
    return Number.isSafeInteger(n) ? n : 0;
  };
  // A message ID is its send time in milliseconds.
  const latest = Math.max(0, ...messages.map(id));
  const since = after ?? latest;
  return {
    after: since,
    latest,
    replies: messages.filter((m) => id(m) > since && !fromUser(record(m), userId)),
  };
}

export function interval(sinceLastMessage: number): number {
  if (sinceLastMessage < HOT_MINUTES * MINUTE) {
    return HOT_SECONDS * SECOND;
  }
  return sinceLastMessage < WARM_MINUTES * MINUTE ? MINUTE : COLD_MINUTES * MINUTE;
}

function timeout(after: number | undefined): ClerkhandError {
  return new ClerkhandError("wait_timeout", "No new message from others before the timeout.", {
    details: { after: String(after) },
  });
}
