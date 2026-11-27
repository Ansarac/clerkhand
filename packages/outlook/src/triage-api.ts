import { ClerkhandError, record } from "@clerkhand/core";
import {
  type Fetch,
  firstResponseMessage,
  propertyUri,
  type Session,
  sendAction,
  sendActionRaw,
  targetFolder,
  typed,
} from "./protocol.js";

export const MAX_ATTACHMENT_BYTES = 26_214_400;
const ATTACHMENTS_ORIGIN = "https://attachments.office.net";
const DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_FIELD = 512;
const MAX_ID = 1024;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting header control characters is the point.
const CONTROL = /[\u0000-\u001f\u007f]/u;
const FORBIDDEN_DESTINATIONS = new Set(["deleteditems", "outbox"]);

export type FlagStatus = "Flagged" | "Complete" | "NotFlagged";
export type AttachmentKind = "file" | "item" | "link";

export interface AttachmentMeta {
  id: string;
  name: string;
  kind: AttachmentKind;
  contentType: string;
  size: number;
  inline: boolean;
}

function updateItem(
  fetchImpl: Fetch,
  session: Session,
  id: string,
  updates: Record<string, unknown>[],
): Promise<Record<string, unknown>> {
  return sendAction(fetchImpl, session, {
    action: "UpdateItem",
    body: {
      ConflictResolution: "AlwaysOverwrite",
      MessageDisposition: "SaveOnly",
      SuppressReadReceipts: true,
      ItemChanges: [
        typed("ItemChange", {
          ItemId: typed("ItemId", { Id: id }),
          Updates: updates,
        }),
      ],
    },
    failCode: "triage_unconfirmed",
    failMessage: "The update request did not complete; read the message to check its state.",
  });
}

export async function setMessageRead(
  fetchImpl: Fetch,
  session: Session,
  id: string,
  isRead: boolean,
): Promise<void> {
  const raw = await updateItem(fetchImpl, session, id, [
    typed("SetItemField", {
      Path: propertyUri("IsRead"),
      Item: typed("Message", { IsRead: isRead }),
    }),
  ]);
  firstResponseMessage("UpdateItem", raw);
}

export async function setMessageFlag(
  fetchImpl: Fetch,
  session: Session,
  id: string,
  status: FlagStatus,
): Promise<void> {
  const raw = await updateItem(fetchImpl, session, id, [
    typed("SetItemField", {
      Path: propertyUri("item:Flag"),
      Item: typed("Message", { Flag: typed("FlagType", { FlagStatus: status }) }),
    }),
  ]);
  firstResponseMessage("UpdateItem", raw);
}

export async function moveMessage(
  fetchImpl: Fetch,
  session: Session,
  id: string,
  destinationFolderId: string,
): Promise<string> {
  if (FORBIDDEN_DESTINATIONS.has(destinationFolderId.toLowerCase())) {
    throw new ClerkhandError(
      "write_disabled",
      "Deleting messages (including moving to Deleted Items) is disabled.",
    );
  }
  const message = firstResponseMessage(
    "MoveItem",
    await sendAction(fetchImpl, session, {
      action: "MoveItem",
      body: {
        ToFolderId: targetFolder(destinationFolderId),
        ItemIds: [typed("ItemId", { Id: id })],
        ReturnNewItemIds: true,
      },
      failCode: "triage_unconfirmed",
      failMessage: "The move request did not complete; check the folder before retrying.",
    }),
  );
  const items = message["Items"];
  const moved = Array.isArray(items) ? record(items[0]) : {};
  const newId = record(moved["ItemId"])["Id"];
  return typeof newId === "string" && newId ? newId : id;
}

function attachmentKind(rawType: unknown): AttachmentKind {
  const typeText = typeof rawType === "string" ? rawType : "";
  if (typeText.startsWith("ItemAttachment")) {
    return "item";
  }
  if (typeText.startsWith("ReferenceAttachment")) {
    return "link";
  }
  return "file";
}

export async function listMessageAttachments(
  fetchImpl: Fetch,
  session: Session,
  messageId: string,
): Promise<AttachmentMeta[]> {
  const message = firstResponseMessage(
    "GetItem",
    await sendAction(fetchImpl, session, {
      action: "GetItem",
      body: {
        ItemShape: typed("ItemResponseShape", {
          BaseShape: "IdOnly",
          AdditionalProperties: [propertyUri("item:Attachments")],
        }),
        ItemIds: [typed("ItemId", { Id: messageId })],
      },
      failCode: "outlook_error",
      failMessage: "Cannot reach Outlook on the web.",
    }),
  );
  const items = message["Items"];
  const item = Array.isArray(items) && items[0] ? record(items[0]) : undefined;
  if (!item) {
    throw new ClerkhandError(
      "mail_not_found",
      "No such message. Use an exact ID from messages or find.",
    );
  }
  const rawList = item["Attachments"];
  if (!Array.isArray(rawList)) {
    return [];
  }
  return rawList.flatMap((entry) => {
    const att = record(entry);
    const id = String(record(att["AttachmentId"])["Id"] ?? "").slice(0, MAX_ID);
    const name = String(att["Name"] ?? "").slice(0, MAX_FIELD);
    if (!id) {
      return [];
    }
    return [
      {
        id,
        name: name || "attachment",
        kind: attachmentKind(att["__type"]),
        contentType: String(att["ContentType"] ?? "application/octet-stream").slice(0, MAX_FIELD),
        size: typeof att["Size"] === "number" ? att["Size"] : 0,
        inline: Boolean(att["IsInline"]),
      },
    ];
  });
}

export async function fetchAttachmentToken(fetchImpl: Fetch, session: Session): Promise<string> {
  const token = await sendActionRaw(fetchImpl, session, {
    action: "GetAttachmentDownloadToken",
    body: typed("GetAttachmentDownloadTokenRequest", { UseNewDownloadTokenLifetime: true }),
    failCode: "outlook_error",
    failMessage: "Cannot reach Outlook on the web.",
    raw: true,
  });
  if (typeof token !== "string" || !token.trim() || CONTROL.test(token)) {
    throw new ClerkhandError(
      "outlook_schema",
      "Outlook did not return a valid attachment download token.",
    );
  }
  return token;
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) {
    return Buffer.alloc(0);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    const buf = Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new ClerkhandError(
        "attachment_too_large",
        `Attachment exceeds the ${maxBytes}-byte download limit.`,
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

/** Downloads one file attachment using only the short-lived download token (never the OWA Bearer). */
export async function downloadAttachmentBytes(
  fetchImpl: Fetch,
  userEmail: string,
  downloadToken: string,
  attachmentId: string,
): Promise<Buffer> {
  const url = `${ATTACHMENTS_ORIGIN}/owa/${encodeURIComponent(userEmail)}/service.svc/s/GetFileAttachment?id=${encodeURIComponent(attachmentId)}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { ["x-token"]: downloadToken },
      redirect: "error",
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof ClerkhandError) {
      throw error;
    }
    // biome-ignore lint/style/useErrorCause: network errors can echo download tokens.
    throw new ClerkhandError("outlook_error", "Cannot reach the Outlook attachments service.");
  }
  if (!response.ok) {
    throw new ClerkhandError(
      "outlook_error",
      `Outlook attachments service returned HTTP ${response.status}.`,
      { details: { status: response.status } },
    );
  }
  return readBoundedBytes(response, MAX_ATTACHMENT_BYTES);
}
