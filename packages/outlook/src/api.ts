import { ClerkhandError, record } from "@clerkhand/core";
import {
  bodyContent,
  createdItemId,
  type Fetch,
  firstResponseMessage,
  folderIdRef,
  mailRecipients,
  parseMailboxConfig,
  propertyUri,
  type RecipientInput,
  type Session,
  sendAction,
  targetFolder,
  typed,
} from "./protocol.js";
import type { Credential } from "./storage.js";

const FOLDER_PAGE_SIZE = 250;
const MAX_FOLDER_PAGES = 10;
const MAX_THREAD_ITEMS = 100;

/** Read-only actions; writes go exclusively through `saveDraftItem` (`SaveOnly` to `drafts`). */
const READ_ACTIONS = new Set([
  "GetOwaUserConfiguration",
  "FindFolder",
  "FindItem",
  "GetItem",
  "GetConversationItems",
]);
const FOLDER_PROPS =
  "folder:DisplayName folder:ParentFolderId folder:FolderClass folder:TotalCount folder:UnreadCount folder:ChildFolderCount folder:DistinguishedFolderId".split(
    " ",
  );
const SUMMARY_PROPS =
  "item:Subject message:From item:DisplayTo item:DateTimeReceived message:IsRead item:IsDraft item:HasAttachments item:Importance item:Flag item:Categories item:Preview item:ConversationId".split(
    " ",
  );
const DETAIL_PROPS = [
  ...SUMMARY_PROPS,
  ..."message:Sender message:ToRecipients message:CcRecipients item:DateTimeSent item:Attachments item:Body".split(
    " ",
  ),
];
const THREAD_PROPS =
  "item:Subject message:From message:ToRecipients message:CcRecipients item:DateTimeReceived item:DateTimeSent message:IsRead item:HasAttachments item:Attachments item:UniqueBody item:Body".split(
    " ",
  );

export type ViewFilter = "All" | "Unread" | "Flagged" | "ToOrCcMe";

/** Sends one read-only OWA action. Errors never echo upstream response text. */
function post(
  fetchImpl: Fetch,
  session: Session,
  action: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!READ_ACTIONS.has(action) || "QueryString" in body) {
    throw new ClerkhandError("write_disabled", "Write operations are disabled in this version.");
  }
  return sendAction(fetchImpl, session, {
    action,
    body,
    failCode: "outlook_error",
    failMessage: "Cannot reach Outlook on the web.",
  });
}

/** The only write in M2: saves one item to `Drafts` (`SaveOnly`). Nothing can leave the mailbox. */
async function saveDraftItem(
  fetchImpl: Fetch,
  session: Session,
  item: Record<string, unknown>,
): Promise<string> {
  return createdItemId(
    await sendAction(fetchImpl, session, {
      action: "CreateItem",
      body: {
        MessageDisposition: "SaveOnly",
        SavedItemFolderId: targetFolder("drafts"),
        Items: [item],
      },
      failCode: "draft_unconfirmed",
      failMessage: "The draft request did not complete; check Outlook Drafts before retrying.",
    }),
  );
}

export const createNewDraft = (
  fetchImpl: Fetch,
  session: Session,
  input: {
    to: readonly RecipientInput[];
    cc: readonly RecipientInput[];
    subject: string;
    html: string;
  },
) =>
  saveDraftItem(
    fetchImpl,
    session,
    typed("Message", {
      Subject: input.subject,
      Body: bodyContent(input.html),
      ToRecipients: mailRecipients(input.to),
      ...(input.cc.length > 0 ? { CcRecipients: mailRecipients(input.cc) } : {}),
    }),
  );

export const createReplyDraft = (
  fetchImpl: Fetch,
  session: Session,
  input: { messageId: string; replyAll: boolean; html: string },
) =>
  saveDraftItem(
    fetchImpl,
    session,
    typed(input.replyAll ? "ReplyAllToItem" : "ReplyToItem", {
      ReferenceItemId: typed("ItemId", { Id: input.messageId }),
      ShouldIgnoreChangeKey: true,
      NewBodyContent: bodyContent(input.html),
    }),
  );

export async function discover(fetchImpl: Fetch, credential: Credential) {
  const raw = await post(
    fetchImpl,
    {
      token: credential.token,
      serviceOrigin: credential.serviceOrigin,
      anchorMailbox: credential.anchorMailbox ?? credential.upn ?? "",
    },
    "GetOwaUserConfiguration",
    { Owaconfigs: ["MasterCategoryList"] },
  );
  return parseMailboxConfig(raw, credential.upn, credential.displayName);
}

export async function whoami(fetchImpl: Fetch, session: Session) {
  const info = parseMailboxConfig(
    await post(fetchImpl, session, "GetOwaUserConfiguration", {
      Owaconfigs: ["MasterCategoryList"],
    }),
  );
  return { displayName: info.displayName, email: info.userEmail, timeZone: info.timeZone };
}

export async function listFolders(fetchImpl: Fetch, session: Session): Promise<unknown[]> {
  const folders: unknown[] = [];
  let offset = 0;
  for (let page = 0; page < MAX_FOLDER_PAGES; page += 1) {
    const message = firstResponseMessage(
      "FindFolder",
      await post(fetchImpl, session, "FindFolder", {
        FolderShape: typed("FolderResponseShape", {
          BaseShape: "IdOnly",
          AdditionalProperties: FOLDER_PROPS.map(propertyUri),
        }),
        ParentFolderIds: [folderIdRef("msgfolderroot")],
        Traversal: "Deep",
        Paging: typed("IndexedPageView", {
          BasePoint: "Beginning",
          Offset: offset,
          MaxEntriesReturned: FOLDER_PAGE_SIZE,
        }),
      }),
    );
    const root = record(message["RootFolder"]);
    const batch = array(root["Folders"]);
    folders.push(...batch);
    if (root["IncludesLastItemInRange"] !== false || batch.length === 0) {
      break;
    }
    offset =
      typeof root["IndexedPagingOffset"] === "number"
        ? root["IndexedPagingOffset"]
        : offset + batch.length;
  }
  return folders;
}

export async function listMessagesPage(
  fetchImpl: Fetch,
  session: Session,
  options: { folder: string; offset: number; max: number; filter: ViewFilter },
) {
  const message = firstResponseMessage(
    "FindItem",
    await post(fetchImpl, session, "FindItem", {
      ItemShape: typed("ItemResponseShape", {
        BaseShape: "IdOnly",
        AdditionalProperties: SUMMARY_PROPS.map(propertyUri),
      }),
      ParentFolderIds: [folderIdRef(options.folder)],
      Traversal: "Shallow",
      Paging: typed("IndexedPageView", {
        BasePoint: "Beginning",
        Offset: options.offset,
        MaxEntriesReturned: options.max,
      }),
      ViewFilter: options.filter,
      SortOrder: [
        typed("SortResults", { Order: "Descending", Path: propertyUri("item:DateTimeReceived") }),
      ],
    }),
  );
  const root = record(message["RootFolder"]);
  const items = array(root["Items"]);
  return {
    items,
    total: typeof root["TotalItemsInView"] === "number" ? root["TotalItemsInView"] : undefined,
    includesLast: root["IncludesLastItemInRange"] !== false,
    nextOffset:
      typeof root["IndexedPagingOffset"] === "number"
        ? root["IndexedPagingOffset"]
        : options.offset + items.length,
  };
}

export async function getMessage(fetchImpl: Fetch, session: Session, id: string): Promise<unknown> {
  const message = firstResponseMessage(
    "GetItem",
    await post(fetchImpl, session, "GetItem", {
      ItemShape: typed("ItemResponseShape", {
        BaseShape: "IdOnly",
        BodyType: "Text",
        AdditionalProperties: DETAIL_PROPS.map(propertyUri),
      }),
      ItemIds: [typed("ItemId", { Id: id })],
    }),
  );
  const items = array(message["Items"]);
  if (items.length === 0 || !items[0]) {
    throw new ClerkhandError(
      "mail_not_found",
      "No such message. Use an exact ID from messages or find.",
    );
  }
  return items[0];
}

export async function getThread(
  fetchImpl: Fetch,
  session: Session,
  conversationId: string,
): Promise<unknown[]> {
  const message = firstResponseMessage(
    "GetConversationItems",
    await post(fetchImpl, session, "GetConversationItems", {
      Conversations: [
        typed("ConversationRequestType", {
          ConversationId: typed("ItemId", { Id: conversationId }),
        }),
      ],
      ItemShape: typed("ItemResponseShape", {
        BaseShape: "IdOnly",
        BodyType: "Text",
        AdditionalProperties: THREAD_PROPS.map(propertyUri),
      }),
      ShapeName: "ItemPart",
      SortOrder: "DateOrderDescending",
      MaxItemsToReturn: MAX_THREAD_ITEMS,
    }),
  );
  const nodes = record(message["Conversation"])["ConversationNodes"];
  if (!Array.isArray(nodes) || nodes.length === 0) {
    throw new ClerkhandError(
      "mail_not_found",
      "No such conversation. Use an exact conversationId from messages, read or find.",
    );
  }
  return nodes.flatMap((node) => {
    const items = record(node)["Items"];
    return Array.isArray(items) ? items : [];
  });
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new ClerkhandError("outlook_schema", "Outlook returned an unexpected response shape.");
  }
  return value;
}
