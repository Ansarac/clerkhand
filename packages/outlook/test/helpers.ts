import { mkdirSync } from "node:fs";
import type { Driver } from "@clerkhand/core";
import type { Context } from "../src/context.js";
import type { Fetch } from "../src/protocol.js";
import { authPaths, outlookCredential, saveCredential } from "../src/storage.js";

export const NOW = Date.UTC(2030, 0, 1);
export const USER_ID = "11111111-1111-1111-1111-111111111111";
export const TENANT_ID = "22222222-2222-2222-2222-222222222222";
export const SERVICE_ORIGIN = "https://outlook.cloud.microsoft";
export const ANCHOR = `PUID:0003BFFD00000000@${TENANT_ID}`;

export function jwt(claims: Record<string, unknown>): string {
  return `${Buffer.from(JSON.stringify({ alg: "synthetic" })).toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.synthetic`;
}

export function token(overrides: Record<string, unknown> = {}, exp = NOW / 1000 + 3600): string {
  return jwt({
    aud: "https://outlook.office.com",
    oid: USER_ID,
    tid: TENANT_ID,
    name: "Synthetic User",
    upn: "synthetic.user@example.test",
    exp,
    ...overrides,
  });
}

export function detail(
  bearer = token(),
  origin = SERVICE_ORIGIN,
  status = 200,
): Record<string, unknown> {
  return {
    url: `${origin}/owa/service.svc?action=GetOwaUserConfiguration&app=Mail`,
    method: "POST",
    status,
    requestId: "synthetic.1",
    headers: { ["Authorization"]: `Bearer ${bearer}`, ["X-AnchorMailbox"]: ANCHOR },
  };
}

/** Verifies `.NET DataContractJsonSerializer` invariant: `__type` is always key 0 when present. */
export function hasTypeKeyFirst(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.every(hasTypeKeyFirst);
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.includes("__type") && keys[0] !== "__type") {
      return false;
    }
    return Object.values(value).every(hasTypeKeyFirst);
  }
  return true;
}

export interface CapturedCall {
  url: string;
  action: string;
  headers: Record<string, string>;
  envelope: Record<string, unknown>;
}

const okItems = (payload: Record<string, unknown>) => ({
  Body: { ResponseMessages: { Items: [{ ResponseClass: "Success", ...payload }] } },
});

const DEFAULT_HANDLERS: Record<string, () => unknown> = {
  GetOwaUserConfiguration: () => ({
    SessionSettings: {
      UserDisplayName: "Synthetic User",
      UserEmailAddress: "synthetic.user@example.test",
    },
    UserOptions: { TimeZone: "UTC" },
  }),
  FindFolder: () =>
    okItems({
      RootFolder: {
        IncludesLastItemInRange: true,
        Folders: [
          {
            FolderId: { Id: "root" },
            DisplayName: "Root",
            DistinguishedFolderId: "msgfolderroot",
            FolderClass: "IPF.Note",
          },
          {
            FolderId: { Id: "inbox" },
            ParentFolderId: { Id: "root" },
            DisplayName: "Inbox",
            DistinguishedFolderId: "inbox",
            FolderClass: "IPF.Note",
            TotalCount: 2,
            UnreadCount: 1,
          },
        ],
      },
    }),
  FindItem: () =>
    okItems({
      RootFolder: {
        TotalItemsInView: 1,
        IncludesLastItemInRange: true,
        Items: [
          {
            ItemId: { Id: "msg-1" },
            ConversationId: { Id: "conv-1" },
            Subject: "Synthetic Subject",
            From: { Mailbox: { Name: "Alice", EmailAddress: "alice@example.test" } },
            DisplayTo: "Synthetic User",
            DateTimeReceived: "2030-01-01T09:00:00Z",
            Preview: "Synthetic preview line",
            IsRead: false,
            HasAttachments: false,
          },
        ],
      },
    }),
  GetItem: () =>
    okItems({
      Items: [
        {
          ItemId: { Id: "msg-1" },
          ConversationId: { Id: "conv-1" },
          Subject: "Synthetic Subject",
          From: { Mailbox: { Name: "Alice", EmailAddress: "alice@example.test" } },
          ToRecipients: [{ Name: "Synthetic User", EmailAddress: "synthetic.user@example.test" }],
          DateTimeReceived: "2030-01-01T09:00:00Z",
          IsRead: false,
          Body: { Value: "Hello from synthetic mail." },
        },
      ],
    }),
  GetConversationItems: () =>
    okItems({
      Conversation: {
        ConversationNodes: [
          {
            Items: [
              {
                ItemId: { Id: "msg-2" },
                ConversationId: { Id: "conv-1" },
                Subject: "Re: Synthetic Subject",
                From: {
                  Mailbox: { Name: "Synthetic User", EmailAddress: "synthetic.user@example.test" },
                },
                DateTimeReceived: "2030-01-01T10:00:00Z",
                IsRead: true,
                UniqueBody: { Value: "Reply without quoted history" },
                Body: { Value: "Reply without quoted history\n\n> Quoted" },
              },
            ],
          },
          {
            Items: [
              {
                ItemId: { Id: "msg-1" },
                ConversationId: { Id: "conv-1" },
                Subject: "Synthetic Subject",
                From: { Mailbox: { Name: "Alice", EmailAddress: "alice@example.test" } },
                DateTimeReceived: "2030-01-01T09:00:00Z",
                IsRead: false,
                UniqueBody: { Value: "Initial question" },
              },
            ],
          },
        ],
      },
    }),
};

/** Synthetic OWA `service.svc` endpoint that validates headers and `__type` key ordering. */
export function outlookService(
  handlers: Record<string, (body: Record<string, unknown>, call: CapturedCall) => unknown> = {},
): { fetch: Fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fake = (input: string | URL | globalThis.Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    const action = url.searchParams.get("action") ?? "";
    const envelope = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if (
      url.origin !== SERVICE_ORIGIN ||
      url.pathname !== "/owa/service.svc" ||
      headers["action"] !== action ||
      !headers["prefer"]?.includes('IdType="ImmutableId"') ||
      !hasTypeKeyFirst(envelope)
    ) {
      return Promise.resolve(new Response(null, { status: 400 }));
    }
    const call: CapturedCall = { url: String(input), action, headers, envelope };
    calls.push(call);
    const handler = handlers[action] ?? DEFAULT_HANDLERS[action];
    if (!handler) {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    const result = handler((envelope["Body"] ?? {}) as Record<string, unknown>, call);
    return Promise.resolve(
      result instanceof Response ? result : Response.json(result, { status: 200 }),
    );
  };
  return { fetch: fake as Fetch, calls };
}

export function context(
  options: {
    credential?: boolean;
    expired?: boolean;
    noResponse?: boolean;
    detail?: Record<string, unknown>;
  } = {},
) {
  const paths = authPaths();
  if (options.credential) {
    mkdirSync(paths.root, { recursive: true });
    const base = outlookCredential(token(), SERVICE_ORIGIN, NOW, ANCHOR);
    saveCredential(paths.credentialsPath, {
      token: base.token,
      expiresAt: options.expired ? new Date(NOW - 1000).toISOString() : base.expiresAt,
      userId: base.userId,
      tenantId: base.tenantId,
      serviceOrigin: SERVICE_ORIGIN,
      anchorMailbox: ANCHOR,
      userEmail: "synthetic.user@example.test",
      userName: "Synthetic User",
      timeZone: "UTC",
    });
  }
  const driverCalls: string[][] = [];
  const opened: string[] = [];
  const captured = options.detail ?? detail();
  let now = NOW;
  const driver: Driver = {
    run: (args) => {
      driverCalls.push([...args]);
      if (args[0] === "open" && args[1] === "about:blank") {
        return Promise.resolve({ lifecycle: { launched: true, reused: false } });
      }
      if (args[0] === "network" && args[1] === "requests" && args[2] === "--filter") {
        return Promise.resolve({ requests: options.noResponse ? [] : [captured] });
      }
      if (args[0] === "network" && args[1] === "request") {
        return Promise.resolve(captured);
      }
      return Promise.resolve({});
    },
    evaluate: () => Promise.resolve({ invalidated: false }) as never,
  };
  const service = outlookService();
  const ctx: Context = {
    paths,
    home: paths.root,
    cwd: paths.root,
    now: () => now,
    sleep: (ms) => {
      now += ms;
      return Promise.resolve();
    },
    profileBusy: () => Promise.resolve(false),
    fetch: service.fetch,
    driver: () => driver,
    openFile: (path) => {
      opened.push(path);
      return Promise.resolve();
    },
  };
  return { ctx, driver, calls: driverCalls, service, opened };
}
