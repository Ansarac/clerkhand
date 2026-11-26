import { ClerkhandError, record, withLock } from "@clerkhand/core";
import { listFolders } from "./api.js";
import { refreshCredential } from "./auth.js";
import { type Context, usage } from "./context.js";
import { distinguishedFolder, type Fetch, type Session } from "./protocol.js";
import { loadCredential, needsRefresh } from "./storage.js";

const MAX_TEXT = 4000;
const MAX_PREVIEW = 250;
const MAX_FIELD = 512;
const MAX_ID_LENGTH = 1024;
const MIN_EXCHANGE_ID_LENGTH = 40;
const MAX_FOLDER_DEPTH = 16;
const REFRESH = { headed: false, waitSeconds: 30 };
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const NOT_AN_ID = /[\u0000-\u001f\s]/u;
const EXCHANGE_ID = /^[A-Za-z0-9+/_=-]+$/u;
const MAIL_WELL_KNOWN = new Set(
  "inbox drafts sentitems deleteditems junkemail outbox archive".split(" "),
);

export interface ReadSession extends Session {
  userId: string;
  userEmail: string;
  userName: string;
  timeZone: string;
}
export interface MailAddress {
  name: string;
  email: string;
}
export interface CompactFolder {
  id: string;
  name: string;
  path: string;
  wellKnown: string | null;
  total: number;
  unread: number;
}

export function itemTarget(target: string, kind: string): string {
  if (!target || target.length > MAX_ID_LENGTH || NOT_AN_ID.test(target)) {
    throw usage(`Use an exact ${kind} ID from messages, read or find.`);
  }
  return target;
}

/**
 * Runs read-only `action` with a valid session. One initial refresh OR one refresh after an
 * authentication rejection; the action is re-run at most once and never loops.
 */
export function withReadSession<T>(
  ctx: Context,
  action: (session: ReadSession) => Promise<T>,
): Promise<T> {
  return withLock(ctx.paths, async () => {
    let refreshed = false;
    if (needsRefresh(loadCredential(ctx.paths.credentialsPath), ctx.now())) {
      await refreshCredential(ctx.paths, REFRESH, ctx);
      refreshed = true;
    }
    try {
      return await action(currentSession(ctx));
    } catch (error) {
      if (
        !(error instanceof ClerkhandError) ||
        error.code !== "authentication_failed" ||
        refreshed
      ) {
        throw error;
      }
      await refreshCredential(ctx.paths, REFRESH, ctx);
      return action(currentSession(ctx));
    }
  });
}

function currentSession(ctx: Context): ReadSession {
  const credential = loadCredential(ctx.paths.credentialsPath);
  if (!credential) {
    throw new ClerkhandError("authentication_failed", "No managed credential after refresh.");
  }
  return {
    token: credential.token,
    serviceOrigin: credential.serviceOrigin,
    anchorMailbox: credential.anchorMailbox,
    userId: credential.userId,
    userEmail: credential.userEmail,
    userName: credential.userName,
    timeZone: credential.timeZone,
  };
}

const text = (value: unknown, max = MAX_FIELD) =>
  typeof value === "string" ? value.slice(0, max) : "";

const cleanPreview = (value: unknown) =>
  text(value, MAX_PREVIEW * 2)
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, MAX_PREVIEW);

function cleanBody(value: unknown): { text: string; textTruncated: boolean } {
  const normalized = (typeof value === "string" ? value : "")
    .replace(/\r\n/gu, "\n")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  return { text: normalized.slice(0, MAX_TEXT), textTruncated: normalized.length > MAX_TEXT };
}

/** Prefer SMTP over Exchange legacy DNs (`/O=EXCHANGELABS/...`) when OWA includes both. */
export function extractAddress(value: unknown): MailAddress | undefined {
  const wrapper = record(value);
  const mailbox = record(wrapper["Mailbox"]);
  const box = Object.keys(mailbox).length > 0 ? mailbox : wrapper;
  const routing = text(box["RoutingType"]).toUpperCase();
  const smtp = text(box["SmtpEmailAddress"]);
  const rawEmail = text(box["EmailAddress"]);
  const email = routing === "EX" && smtp ? smtp : smtp || rawEmail;
  const name = text(box["Name"]);
  if (!(name || email)) {
    return undefined;
  }
  return { name, email: email.startsWith("/O=") && !smtp ? "" : email };
}

const extractAddresses = (value: unknown): MailAddress[] =>
  Array.isArray(value)
    ? value.map(extractAddress).filter((entry): entry is MailAddress => entry !== undefined)
    : [];

function isMailFolder(wellKnown: string | null, folderClass: string): boolean {
  if (wellKnown && MAIL_WELL_KNOWN.has(wellKnown)) {
    return true;
  }
  return (
    wellKnown !== "msgfolderroot" && (folderClass === "" || folderClass.startsWith("IPF.Note"))
  );
}

export function compactFolders(rawFolders: unknown[]): { folders: CompactFolder[] } {
  const entries = rawFolders.flatMap((raw) => {
    const folder = record(raw);
    const id = text(record(folder["FolderId"])["Id"], MAX_ID_LENGTH);
    const name = text(folder["DisplayName"]);
    if (!(id && name)) {
      return [];
    }
    const wellKnownRaw = text(folder["DistinguishedFolderId"]).toLowerCase();
    return [
      {
        id,
        parentId: text(record(folder["ParentFolderId"])["Id"], MAX_ID_LENGTH),
        name,
        wellKnown: wellKnownRaw ? wellKnownRaw : null,
        folderClass: text(folder["FolderClass"]),
        total: typeof folder["TotalCount"] === "number" ? folder["TotalCount"] : 0,
        unread: typeof folder["UnreadCount"] === "number" ? folder["UnreadCount"] : 0,
      },
    ];
  });
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const pathOf = (entry: (typeof entries)[number]): string => {
    const parts = [entry.name];
    let current = entry.parentId ? byId.get(entry.parentId) : undefined;
    for (let depth = 0; current && depth < MAX_FOLDER_DEPTH; depth += 1) {
      if (current.wellKnown === "msgfolderroot") {
        break;
      }
      parts.unshift(current.name);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return parts.join("/");
  };
  return {
    folders: entries
      .filter((entry) => isMailFolder(entry.wellKnown, entry.folderClass))
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        path: pathOf(entry),
        wellKnown: entry.wellKnown,
        total: entry.total,
        unread: entry.unread,
      })),
  };
}

export async function resolveFolder(
  fetchImpl: Fetch,
  activeSession: Session,
  input: string | undefined,
): Promise<{ folderId: string; label: string }> {
  const ref = (input ?? "inbox").trim();
  if (!ref || ref.length > MAX_ID_LENGTH) {
    throw usage("Provide a valid folder name, path or ID.");
  }
  const known = distinguishedFolder(ref);
  if (known) {
    return { folderId: known, label: known };
  }
  if (ref.length >= MIN_EXCHANGE_ID_LENGTH && EXCHANGE_ID.test(ref)) {
    return { folderId: ref, label: ref };
  }
  const { folders } = compactFolders(await listFolders(fetchImpl, activeSession));
  const target = ref.toLowerCase();
  const pathMatch = folders.find((f) => f.path.toLowerCase() === target);
  if (pathMatch) {
    return { folderId: pathMatch.id, label: pathMatch.path };
  }
  const nameMatches = folders.filter((f) => f.name.toLowerCase() === target);
  if (nameMatches.length === 1 && nameMatches[0]) {
    return { folderId: nameMatches[0].id, label: nameMatches[0].path };
  }
  if (nameMatches.length > 1) {
    throw new ClerkhandError(
      "folder_ambiguous",
      "Multiple folders match that name; use the full folder path or exact ID from folders.",
      { details: { candidates: nameMatches.map((f) => ({ id: f.id, path: f.path })) } },
    );
  }
  throw new ClerkhandError(
    "mail_not_found",
    "No such mail folder. Run clerkhand-outlook folders to list available folders.",
  );
}

export function compactMessageSummary(raw: unknown) {
  const item = record(raw);
  const id = text(record(item["ItemId"])["Id"], MAX_ID_LENGTH);
  if (!id) {
    throw new ClerkhandError("outlook_schema", "Outlook returned a message without an ID.");
  }
  const importance = text(item["Importance"]).toLowerCase();
  return {
    id,
    conversationId: text(record(item["ConversationId"])["Id"], MAX_ID_LENGTH),
    subject: text(item["Subject"]),
    from: extractAddress(item["From"]) ?? { name: "", email: "" },
    to: text(item["DisplayTo"]),
    receivedAt: text(item["DateTimeReceived"]),
    preview: cleanPreview(item["Preview"]),
    unread: item["IsRead"] === false,
    flagged: text(record(item["Flag"])["FlagStatus"]) === "Flagged",
    hasAttachments: Boolean(item["HasAttachments"]),
    ...(importance === "high" || importance === "low" ? { importance } : {}),
  };
}

export function compactMessageDetail(raw: unknown, preferUniqueBody = false) {
  const item = record(raw);
  const summary = compactMessageSummary(item);
  const uniqueBody = record(item["UniqueBody"])["Value"];
  const chosen =
    preferUniqueBody && typeof uniqueBody === "string" ? uniqueBody : record(item["Body"])["Value"];
  const body = cleanBody(chosen);
  const rawAttachments = item["Attachments"];
  const attachments = Array.isArray(rawAttachments)
    ? rawAttachments.flatMap((entry) => {
        const att = record(entry);
        const name = text(att["Name"]);
        return name
          ? [
              {
                name,
                contentType: text(att["ContentType"]),
                size: typeof att["Size"] === "number" ? att["Size"] : 0,
                inline: Boolean(att["IsInline"]),
              },
            ]
          : [];
      })
    : [];
  return {
    id: summary.id,
    conversationId: summary.conversationId,
    subject: summary.subject,
    from: summary.from,
    to: extractAddresses(item["ToRecipients"]),
    cc: extractAddresses(item["CcRecipients"]),
    receivedAt: summary.receivedAt,
    sentAt: text(item["DateTimeSent"]),
    unread: summary.unread,
    flagged: summary.flagged,
    ...(summary.importance ? { importance: summary.importance } : {}),
    text: body.text,
    textTruncated: body.textTruncated,
    attachments,
  };
}

export function compactThread(conversationId: string, rawItems: unknown[]) {
  const messages = rawItems
    .map((item) => compactMessageDetail(item, true))
    .sort((a, b) => (a.receivedAt || a.sentAt).localeCompare(b.receivedAt || b.sentAt));
  return { conversationId, messages };
}
