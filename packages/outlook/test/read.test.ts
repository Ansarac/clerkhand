import { describe, expect, it } from "vitest";
import { main } from "../src/main.js";
import { context, outlookService } from "./helpers.js";

interface CliReply {
  ok: boolean;
  data: Record<string, unknown>;
  error: { code: string; message: string };
}

async function run(argv: string[], ctx = context({ credential: true }).ctx) {
  let text = "";
  const exitCode = await main(
    argv,
    {
      stdout: (line) => {
        text = line;
      },
    },
    ctx,
  );
  return { exitCode, body: JSON.parse(text) as CliReply };
}

describe("read commands", () => {
  it("lists only mail folders and computes nested paths", async () => {
    const { ctx } = context({ credential: true });
    ctx.fetch = outlookService({
      FindFolder: () => ({
        Body: {
          ResponseMessages: {
            Items: [
              {
                ResponseClass: "Success",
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
                      TotalCount: 10,
                      UnreadCount: 3,
                    },
                    {
                      FolderId: { Id: "proj" },
                      ParentFolderId: { Id: "inbox" },
                      DisplayName: "Projects",
                      FolderClass: "IPF.Note",
                      TotalCount: 4,
                      UnreadCount: 1,
                    },
                    {
                      FolderId: { Id: "cal" },
                      ParentFolderId: { Id: "root" },
                      DisplayName: "Calendar",
                      DistinguishedFolderId: "calendar",
                      FolderClass: "IPF.Appointment",
                    },
                  ],
                },
              },
            ],
          },
        },
      }),
    }).fetch;

    const { exitCode, body } = await run(["folders"], ctx);
    expect(exitCode).toBe(0);
    expect(body.data["folders"]).toEqual([
      { id: "inbox", name: "Inbox", path: "Inbox", wellKnown: "inbox", total: 10, unread: 3 },
      {
        id: "proj",
        name: "Projects",
        path: "Inbox/Projects",
        wellKnown: null,
        total: 4,
        unread: 1,
      },
    ]);
  });

  it("passes view filters and folder aliases in messages", async () => {
    const { ctx } = context({ credential: true });
    const service = outlookService();
    ctx.fetch = service.fetch;

    const { exitCode, body } = await run(
      ["messages", "--folder", "sent", "--unread", "--limit", "5"],
      ctx,
    );
    expect(exitCode).toBe(0);
    expect(body.data["folder"]).toBe("sentitems");
    expect(service.calls[0]?.envelope["Body"]).toMatchObject({
      ViewFilter: "Unread",
      ParentFolderIds: [{ ["__type"]: "DistinguishedFolderId:#Exchange", Id: "sentitems" }],
    });
  });

  it("rejects conflicting message filters", async () => {
    const { exitCode, body } = await run(["messages", "--unread", "--flagged"]);
    expect(exitCode).toBe(2);
    expect(body.error.code).toBe("usage");
  });

  it("normalizes Exchange legacy DNs, truncates long bodies and keeps attachment metadata", async () => {
    const { ctx } = context({ credential: true });
    const service = outlookService({
      GetItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [
              {
                ResponseClass: "Success",
                Items: [
                  {
                    ItemId: { Id: "msg-long" },
                    ConversationId: { Id: "conv-1" },
                    Subject: "Quarterly Plan",
                    From: {
                      Mailbox: {
                        Name: "Alice Synthetic",
                        EmailAddress: "/O=EXCHANGELABS/OU=SYNTHETIC/CN=ALICE",
                        SmtpEmailAddress: "alice@example.test",
                        RoutingType: "EX",
                      },
                    },
                    ToRecipients: [
                      { Name: "Synthetic User", EmailAddress: "synthetic.user@example.test" },
                    ],
                    DateTimeReceived: "2030-01-01T09:00:00Z",
                    IsRead: false,
                    HasAttachments: true,
                    Attachments: [
                      {
                        Name: "plan.pdf",
                        ContentType: "application/pdf",
                        Size: 2048,
                        IsInline: false,
                        Content: "c2VjcmV0LWJhc2U2NA==",
                      },
                    ],
                    Body: { Value: "x".repeat(4500) },
                  },
                ],
              },
            ],
          },
        },
      }),
    });
    ctx.fetch = service.fetch;

    const { exitCode, body } = await run(["read", "msg-long"], ctx);
    expect(exitCode).toBe(0);
    expect(body.data).toMatchObject({
      id: "msg-long",
      from: { name: "Alice Synthetic", email: "alice@example.test" },
      unread: true,
      textTruncated: true,
      attachments: [
        { name: "plan.pdf", contentType: "application/pdf", size: 2048, inline: false },
      ],
    });
    expect(body.data["text"]).toHaveLength(4000);
    expect(JSON.stringify(body)).not.toContain("c2VjcmV0LWJhc2U2NA==");
  });

  it("returns conversation messages oldest first using UniqueBody", async () => {
    const { exitCode, body } = await run(["thread", "conv-1"]);
    expect(exitCode).toBe(0);
    const messages = body.data["messages"] as { id: string; text: string }[];
    expect(messages.map((m) => m.text)).toEqual([
      "Initial question",
      "Reply without quoted history",
    ]);
  });

  it("finds messages by query, sender and since date without server QueryString", async () => {
    const { ctx } = context({ credential: true });
    const service = outlookService({
      FindItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [
              {
                ResponseClass: "Success",
                RootFolder: {
                  IncludesLastItemInRange: false,
                  Items: [
                    {
                      ItemId: { Id: "m-new" },
                      ConversationId: { Id: "c-1" },
                      Subject: "Budget review",
                      From: { Mailbox: { Name: "Alice", EmailAddress: "alice@example.test" } },
                      DateTimeReceived: "2030-01-05T10:00:00Z",
                      Preview: "Please review Q1 numbers",
                      IsRead: false,
                    },
                    {
                      ItemId: { Id: "m-old" },
                      ConversationId: { Id: "c-2" },
                      Subject: "Budget review old",
                      From: { Mailbox: { Name: "Alice", EmailAddress: "alice@example.test" } },
                      DateTimeReceived: "2029-12-20T10:00:00Z",
                      Preview: "Older item",
                      IsRead: true,
                    },
                  ],
                },
              },
            ],
          },
        },
      }),
    });
    ctx.fetch = service.fetch;

    const { exitCode, body } = await run(
      ["find", "budget q1", "--from", "alice", "--since", "2030-01-01"],
      ctx,
    );
    expect(exitCode).toBe(0);
    const matches = body.data["matches"] as { id: string }[];
    expect(matches.map((m) => m.id)).toEqual(["m-new"]);
    expect(body.data["partial"]).toBe(false);
    expect(service.calls[0]?.envelope["Body"]).not.toHaveProperty("QueryString");
  });

  it("refreshes and retries at most once on HTTP 440, and refuses disabled writes", async () => {
    const { ctx, calls } = context({ credential: true });
    let attempts = 0;
    const base = outlookService();
    ctx.fetch = (input, init) => {
      const action = new URL(String(input)).searchParams.get("action");
      if (action === "FindFolder") {
        attempts += 1;
        if (attempts === 1) {
          return Promise.resolve(new Response(null, { status: 440 }));
        }
      }
      return base.fetch(input, init);
    };

    const ok = await run(["folders"], ctx);
    expect(ok.exitCode).toBe(0);
    expect(attempts).toBe(2);
    expect(calls.some((args) => args[0] === "open")).toBe(true);

    for (const disabled of ["send", "delete", "rules"]) {
      const result = await run([disabled], ctx);
      expect(result.exitCode).toBe(1);
      expect(result.body.error.code).toBe("write_disabled");
    }
  });
});
