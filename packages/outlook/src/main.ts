import { ClerkhandError, failure, success } from "@clerkhand/core";
import { attachments } from "./commands/attachments.js";
import { auth } from "./commands/auth.js";
import { draft } from "./commands/draft.js";
import { find } from "./commands/find.js";
import { folders, messages, read, thread, whoami } from "./commands/read.js";
import { setup } from "./commands/setup.js";
import { archive, flag, mark, move } from "./commands/triage.js";
import { type Command, type Context, usage } from "./context.js";
import { UNIMPLEMENTED_WRITES } from "./permissions.js";

const USAGE = `Usage: clerkhand-outlook <command> [options]
  auth status                    Local credential status (no network validation)
  auth refresh [--headed] [--wait N]   Refresh and verify credentials (default wait 30s, max 300s)
  status                         Alias for auth status
  whoami                         Verify mailbox identity with Outlook
  folders                        List mail folders with total and unread counts
  messages [--folder F] [--unread|--flagged|--to-me] [--limit N]   List messages (default inbox, 20, max 200)
  read <message-id>              Read one message as plain text (keeps unread state)
  thread <conversation-id>       Read a conversation thread, oldest first
  find [query] [--folder F] [--from S] [--unread] [--since YYYY-MM-DD] [--limit N]   Find recent messages
  draft --to <addr|self> [--cc <addr>] --subject S --text T   Save a new draft in Outlook Drafts
  draft --reply <message-id> [--all] --text T                 Save a reply draft in Outlook Drafts
  mark <message-id> --read|--unread                           Mark a message read or unread
  flag <message-id> [--complete|--clear]                      Flag, complete or unflag a message
  move <message-id> --folder <folder>                         Move a message to another mail folder
  archive <message-id>                                        Move a message to Archive
  attachments <message-id> --save-dir <dir> [--name <file>] [--open]   Save file attachments; --open hands one .ics/.vcs to the default app
  setup claude [--scope user|project] [--write]
Drafts stay in Outlook Drafts (never sent). Direct send, deleting and inbox rules are disabled. Output is JSON.`;

const WRITES = new Set<string>(UNIMPLEMENTED_WRITES);

export const COMMANDS: Record<string, Command> = {
  auth,
  status: (args, ctx) => auth(["status", ...args], ctx),
  whoami,
  folders,
  messages,
  read,
  thread,
  find,
  draft,
  mark,
  flag,
  move,
  archive,
  attachments,
  setup,
};

export async function main(
  argv: readonly string[],
  io: { stdout: (text: string) => void },
  ctx: Context,
): Promise<number> {
  const [name, ...args] = argv;
  if (name === undefined || name === "--help" || name === "-h") {
    io.stdout(USAGE);
    return 0;
  }
  try {
    if (WRITES.has(name)) {
      throw new ClerkhandError(
        "write_disabled",
        "Direct sending, deleting and inbox rules are disabled; use draft to save in Outlook Drafts.",
      );
    }
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
    if (!command) {
      throw usage(`Unknown command: ${name}. Run clerkhand-outlook --help.`);
    }
    io.stdout(success(await command(args, ctx)));
    return 0;
  } catch (error) {
    const safe =
      error instanceof ClerkhandError
        ? error
        : new ClerkhandError("internal", "The operation failed; raw diagnostics were suppressed.");
    const result = failure(safe);
    io.stdout(result.text);
    return result.exitCode;
  }
}
