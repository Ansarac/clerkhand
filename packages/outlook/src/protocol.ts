import { ClerkhandError, EXIT_USAGE, record } from "@clerkhand/core";
import { isServiceOrigin } from "./storage.js";

const TIMEOUT_MS = 30_000;
const HTTP_UNAUTHORIZED = 401;
const HTTP_LOGIN_TIMEOUT = 440;
const SERVER_VERSION = "V2018_01_08";
const SAFE_CODE = /^[A-Za-z0-9_]{1,80}$/u;
const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u;
const ANGLE_ADDR = /^(?<label>.*?)<\s*(?<addr>[^<>\s]+)\s*>$/u;
const QUOTED_NAME = /^"(?<q>.*)"$/u;

const NOT_FOUND_CODES = new Set([
  "ErrorItemNotFound",
  "ErrorFolderNotFound",
  "ErrorInvalidId",
  "ErrorInvalidIdMalformed",
  "ErrorInvalidIdNotAnItemAttachmentId",
  "ErrorNonExistentMailbox",
]);
const DISTINGUISHED_FOLDERS = new Set([
  "msgfolderroot",
  "inbox",
  "drafts",
  "sentitems",
  "deleteditems",
  "junkemail",
  "outbox",
  "archive",
]);
const FOLDER_ALIASES: Record<string, string> = {
  sent: "sentitems",
  deleted: "deleteditems",
  trash: "deleteditems",
  junk: "junkemail",
  spam: "junkemail",
  draft: "drafts",
};

export interface RecipientInput {
  name?: string;
  email: string;
}
export type Fetch = typeof fetch;
export interface Session {
  token: string;
  serviceOrigin: string;
  anchorMailbox: string;
}

export async function sendActionRaw(
  fetchImpl: Fetch,
  session: Session,
  request: {
    action: string;
    body: Record<string, unknown>;
    failCode: string;
    failMessage: string;
    raw?: boolean;
  },
): Promise<unknown> {
  if (!isServiceOrigin(session.serviceOrigin)) {
    throw new ClerkhandError("outlook_error", "Refused a request outside Outlook on the web.");
  }
  const url = `${session.serviceOrigin}/owa/service.svc?action=${encodeURIComponent(request.action)}&app=Mail`;
  const payload = request.raw ? request.body : buildEnvelope(request.action, request.body);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.token}`,
        Action: request.action,
        ["Content-Type"]: "application/json; charset=utf-8",
        Accept: "application/json",
        Prefer: 'IdType="ImmutableId"',
        ...(session.anchorMailbox ? { ["X-AnchorMailbox"]: session.anchorMailbox } : {}),
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // biome-ignore lint/style/useErrorCause: network errors can echo request headers.
    throw new ClerkhandError(request.failCode, request.failMessage);
  }
  if (response.status === HTTP_UNAUTHORIZED || response.status === HTTP_LOGIN_TIMEOUT) {
    throw new ClerkhandError("authentication_failed", "Outlook rejected the credential.");
  }
  if (!response.ok) {
    throw new ClerkhandError("outlook_error", `Outlook returned HTTP ${response.status}.`, {
      details: { status: response.status },
    });
  }
  try {
    return await response.json();
  } catch {
    // biome-ignore lint/style/useErrorCause: parser errors can quote HTML or secret payloads.
    throw new ClerkhandError("outlook_schema", "Outlook returned an invalid response.");
  }
}

export async function sendAction(
  fetchImpl: Fetch,
  session: Session,
  request: { action: string; body: Record<string, unknown>; failCode: string; failMessage: string },
): Promise<Record<string, unknown>> {
  return record(await sendActionRaw(fetchImpl, session, request));
}

/** `.NET DataContractJsonSerializer` requires `__type` to be the first key of every typed object. */
export function typed(name: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { ["__type"]: `${name}:#Exchange`, ...fields };
}

export const propertyUri = (fieldUri: string) => typed("PropertyUri", { ["FieldURI"]: fieldUri });

export function distinguishedFolder(value: string): string | undefined {
  const key = value
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/gu, "");
  const mapped = FOLDER_ALIASES[key] ?? key;
  return DISTINGUISHED_FOLDERS.has(mapped) ? mapped : undefined;
}

export function folderIdRef(folder: string): Record<string, unknown> {
  const known = distinguishedFolder(folder);
  return known ? typed("DistinguishedFolderId", { Id: known }) : typed("FolderId", { Id: folder });
}

export const targetFolder = (folder: string) =>
  typed("TargetFolderId", { BaseFolderId: folderIdRef(folder) });

export const bodyContent = (html: string) =>
  typed("BodyContentType", { BodyType: "HTML", Value: html });

/** Parses `email`, `"Name <email>"`, or `self` (resolved to the signed-in mailbox). */
export function parseRecipients(
  inputs: readonly string[],
  self: { email: string; name: string },
): RecipientInput[] {
  const items = inputs
    .flatMap((raw) => raw.split(";"))
    .map((entry) => entry.trim())
    .filter(Boolean);
  return items.map((entry) => {
    if (entry.toLowerCase() === "self") {
      return { name: self.name, email: self.email };
    }
    const angle = ANGLE_ADDR.exec(entry);
    const email = (angle?.groups?.["addr"] ?? entry).trim();
    if (!EMAIL_PATTERN.test(email)) {
      throw new ClerkhandError("usage", `Invalid recipient email address: ${entry}`, {
        exitCode: EXIT_USAGE,
      });
    }
    const rawName = angle?.groups?.["label"]?.trim().replace(QUOTED_NAME, "$<q>").trim();
    return rawName ? { name: rawName, email } : { email };
  });
}

/** OWA JSON mail recipients must be flat objects without `__type` (nested Mailbox fails). */
export function mailRecipients(recipients: readonly RecipientInput[]): Record<string, unknown>[] {
  return recipients.map((r) =>
    r.name
      ? { Name: r.name, EmailAddress: r.email, RoutingType: "SMTP" }
      : { EmailAddress: r.email, RoutingType: "SMTP" },
  );
}

export function buildEnvelope(action: string, body: Record<string, unknown>) {
  return typed(`${action}JsonRequest`, {
    Header: typed("JsonRequestHeaders", {
      RequestServerVersion: SERVER_VERSION,
      TimeZoneContext: typed("TimeZoneContext", {
        TimeZoneDefinition: typed("TimeZoneDefinitionType", { Id: "UTC" }),
      }),
    }),
    Body: typed(`${action}Request`, body),
  });
}

export function checkResponseItem(
  action: string,
  item: Record<string, unknown>,
): Record<string, unknown> {
  if (item["ResponseClass"] === "Error") {
    const rawCode = String(item["ResponseCode"] ?? "");
    const code = SAFE_CODE.test(rawCode) ? rawCode : "ErrorUnknown";
    if (NOT_FOUND_CODES.has(code)) {
      throw new ClerkhandError(
        "mail_not_found",
        "No such message or folder. Use an exact ID from folders, messages or find.",
      );
    }
    throw new ClerkhandError("outlook_error", `Outlook rejected ${action} (${code}).`, {
      details: { code },
    });
  }
  return item;
}

export function firstResponseMessage(
  action: string,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const body = record(raw["Body"]);
  checkResponseItem(action, body);
  const items = record(body["ResponseMessages"])["Items"];
  if (!Array.isArray(items) || items.length === 0) {
    throw new ClerkhandError("outlook_schema", "Outlook returned an unexpected response shape.");
  }
  return checkResponseItem(action, record(items[0]));
}

export function createdItemId(raw: Record<string, unknown>): string {
  const message = firstResponseMessage("CreateItem", raw);
  const items = message["Items"];
  const first = Array.isArray(items) ? record(items[0]) : {};
  const id = record(first["ItemId"])["Id"];
  if (typeof id !== "string" || !id) {
    throw new ClerkhandError("outlook_schema", "Outlook did not return the created draft ID.");
  }
  return id;
}

export function parseMailboxConfig(
  raw: Record<string, unknown>,
  fallbackEmail?: string,
  fallbackName?: string,
) {
  const body = record(raw["Body"]);
  checkResponseItem("GetOwaUserConfiguration", body);
  const topSettings = record(raw["SessionSettings"]);
  const settings =
    Object.keys(topSettings).length > 0 ? topSettings : record(body["SessionSettings"]);
  const topOptions = record(raw["UserOptions"]);
  const options = Object.keys(topOptions).length > 0 ? topOptions : record(body["UserOptions"]);
  const nonEmpty = (v: unknown) =>
    typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
  const email =
    nonEmpty(settings["UserEmailAddress"]) ??
    nonEmpty(settings["UserPrincipalName"]) ??
    fallbackEmail;
  const displayName = nonEmpty(settings["UserDisplayName"]) ?? fallbackName ?? email;
  if (!(email && displayName)) {
    throw new ClerkhandError("outlook_schema", "Outlook returned an invalid mailbox identity.");
  }
  return { userEmail: email, displayName, timeZone: nonEmpty(options["TimeZone"]) ?? "UTC" };
}
