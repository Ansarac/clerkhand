import { ClerkhandError } from "@clerkhand/core";
import { listMessages } from "../api.js";
import { type Command, type Context, parse, usage } from "../context.js";
import { chatTarget, compactMessages, fromUser, withReadSession } from "../read.js";
import { record } from "../storage.js";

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
const HTTP_TOO_MANY = 429;
const HTTP_SERVER_ERROR = 500;

/**
 * Blocks until someone else writes in the chat after message `--after` (default: the newest one
 * when waiting starts), then returns those messages and the newest one's ID as `after`, so the
 * next wait resumes there. Polls with GET requests only, more often while the chat is active (see
 * `interval`). Busy locks, network failures, throttling and server errors are retried with
 * backoff; other errors end the wait.
 */
export const wait: Command = async (args, ctx) => {
  const { chatId, minutes, after: start } = options(args);
  let after = start;
  const startedAt = ctx.now();
  const deadline = startedAt + minutes * MINUTE;
  let delay = MINUTE;
  let lastError: ClerkhandError | undefined;
  while (true) {
    try {
      // If the first poll failed, messages written since the wait started still count.
      const result = await poll(
        ctx,
        chatId,
        after,
        lastError ? startedAt : Number.POSITIVE_INFINITY,
      );
      if (result.replies.length > 0) {
        return { chatId, ...result.output };
      }
      ({ after } = result);
      delay = interval(ctx.now() - result.latest);
      lastError = undefined;
    } catch (error) {
      lastError = retryable(error);
      // A busy lock is another clerkhand command finishing; try again without backing off.
      delay = lastError.code === "profile_busy" ? delay : Math.min(delay * 2, MAX_INTERVAL);
    }
    const remaining = deadline - ctx.now();
    if (remaining <= 0) {
      throw lastError ?? timeout(after ?? 0);
    }
    await ctx.sleep(Math.min(delay, remaining));
  }
};

/** Returns errors worth retrying and rethrows the rest. */
function retryable(error: unknown): ClerkhandError {
  if (!(error instanceof ClerkhandError)) {
    throw error;
  }
  const status = record(error.details)["status"];
  // No status: the service could not be reached.
  const transient =
    typeof status !== "number" || status === HTTP_TOO_MANY || status >= HTTP_SERVER_ERROR;
  if (error.code === "profile_busy" || (error.code === "teams_error" && transient)) {
    return error;
  }
  throw error;
}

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

/** A message ID is its send time in milliseconds; 0 if missing. */
function messageId(message: unknown): number {
  const n = Number(record(message)["id"]);
  return Number.isSafeInteger(n) ? n : 0;
}

/**
 * Messages from others after `after`. Without `after`, the start is the newest message, or
 * `notAfter` if that is earlier.
 */
async function poll(ctx: Context, chatId: string, after: number | undefined, notAfter: number) {
  const fetched = await withReadSession(ctx, async (session) => ({
    messages: await listMessages(ctx.fetch, session, chatId, MAX_MESSAGES + 1),
    userId: session.userId,
  }));
  const { messages } = fetched;
  const ids = messages.map(messageId);
  const latest = Math.max(0, ...ids);
  const since = after ?? Math.min(latest, notAfter);
  const replies = messages.filter(
    (m, i) => (ids[i] ?? 0) > since && !fromUser(record(m), fetched.userId),
  );
  // A full window that does not reach `since` may have missed older replies.
  const missed = messages.length > MAX_MESSAGES && Math.min(...ids) > since;
  const compact = compactMessages(replies, MAX_MESSAGES);
  return {
    after: since,
    latest,
    replies,
    output: {
      after: String(Math.max(...replies.map(messageId))),
      messages: compact.messages,
      truncated: compact.truncated || missed,
    },
  };
}

export function interval(sinceLastMessage: number): number {
  if (sinceLastMessage < HOT_MINUTES * MINUTE) {
    return HOT_SECONDS * SECOND;
  }
  return sinceLastMessage < WARM_MINUTES * MINUTE ? MINUTE : COLD_MINUTES * MINUTE;
}

function timeout(after: number): ClerkhandError {
  return new ClerkhandError("wait_timeout", "No new message from others before the timeout.", {
    details: { after: String(after) },
  });
}
