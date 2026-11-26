import { createHash } from "node:crypto";
import { ClerkhandError, record } from "@clerkhand/core";
import { createNewDraft, createReplyDraft, getMessage } from "../api.js";
import { type Command, parse, usage } from "../context.js";
import { toMailHtml } from "../format.js";
import { parseRecipients } from "../protocol.js";
import { compactMessageDetail, itemTarget, type MailAddress, withReadSession } from "../read.js";

const MAX_TEXT = 8000;
const MAX_SUBJECT = 500;
const HASH_LENGTH = 12;
const DRAFT_USAGE = `Usage:
  clerkhand-outlook draft --to <addr|self> [--cc <addr>] --subject <S> --text <T>
  clerkhand-outlook draft --reply <message-id> [--all] --text <T>`;

/** Content digest binding the created draft ID, subject, resolved recipients and text. */
export function draftHash(input: {
  draftId: string;
  subject: string;
  to: readonly MailAddress[];
  cc: readonly MailAddress[];
  text: string;
}): string {
  const fmt = (list: readonly MailAddress[]) => list.map((a) => a.email.toLowerCase()).join(",");
  return createHash("sha256")
    .update(`${input.draftId}\n${input.subject}\n${fmt(input.to)}\n${fmt(input.cc)}\n${input.text}`)
    .digest("hex")
    .slice(0, HASH_LENGTH);
}

interface NewDraftArgs {
  mode: "new";
  to: string[];
  cc: string[];
  subject: string;
  text: string;
}
interface ReplyDraftArgs {
  mode: "reply";
  messageId: string;
  replyAll: boolean;
  text: string;
}

function parseDraftArgs(args: string[]): NewDraftArgs | ReplyDraftArgs {
  const { values, positionals } = parse(args, {
    allowPositionals: false,
    options: {
      to: { type: "string", multiple: true },
      cc: { type: "string", multiple: true },
      subject: { type: "string" },
      reply: { type: "string" },
      all: { type: "boolean" },
      text: { type: "string" },
    },
  });
  const text = values.text ?? "";
  if (positionals.length > 0 || text.trim() === "" || text.length > MAX_TEXT) {
    throw usage(`${DRAFT_USAGE}\n--text must be non-empty and at most ${MAX_TEXT} characters.`);
  }
  if (values.reply !== undefined) {
    if (values.to || values.cc || values.subject !== undefined) {
      throw usage("--reply cannot be combined with --to, --cc or --subject.");
    }
    return {
      mode: "reply",
      messageId: itemTarget(values.reply, "message"),
      replyAll: values.all ?? false,
      text,
    };
  }
  const to = values.to ?? [];
  const subject = (values.subject ?? "").trim();
  if (values.all || to.length === 0 || subject === "" || subject.length > MAX_SUBJECT) {
    throw usage(DRAFT_USAGE);
  }
  return { mode: "new", to, cc: values.cc ?? [], subject, text };
}

/**
 * Creates a real unsent draft in the user's Outlook `Drafts` folder (`SaveOnly`) and reads it back
 * so the user and agent can verify the exact resolved `to`, `cc` and `subject`. Nothing is sent.
 */
export const draft: Command = (args, ctx) => {
  const parsed = parseDraftArgs(args);
  const html = toMailHtml(parsed.text);
  return withReadSession(ctx, async (session) => {
    const self = { email: session.userEmail, name: session.userName };
    const draftId =
      parsed.mode === "new"
        ? await createNewDraft(ctx.fetch, session, {
            to: parseRecipients(parsed.to, self),
            cc: parseRecipients(parsed.cc, self),
            subject: parsed.subject,
            html,
          })
        : await createReplyDraft(ctx.fetch, session, {
            messageId: parsed.messageId,
            replyAll: parsed.replyAll,
            html,
          });
    const rawSaved = await getMessage(ctx.fetch, session, draftId);
    if (record(rawSaved)["IsDraft"] === false) {
      throw new ClerkhandError("outlook_schema", "Outlook returned a non-draft item.");
    }
    const saved = compactMessageDetail(rawSaved);
    let replyKind: "new" | "reply" | "replyAll" = "new";
    if (parsed.mode === "reply") {
      replyKind = parsed.replyAll ? "replyAll" : "reply";
    }
    return {
      draftId: saved.id,
      conversationId: saved.conversationId,
      replyKind,
      subject: saved.subject,
      to: saved.to,
      cc: saved.cc,
      isDraft: true,
      hash: draftHash({
        draftId: saved.id,
        subject: saved.subject,
        to: saved.to,
        cc: saved.cc,
        text: saved.text,
      }),
    };
  });
};
