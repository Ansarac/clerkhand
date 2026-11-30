import { describe, expect, it } from "vitest";
import { toMailHtml } from "../src/format.js";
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

describe("toMailHtml", () => {
  it("escapes raw HTML while rendering paragraphs, lists, bold, code and bare links", () => {
    const html = toMailHtml(
      "Hi <script>alert(1)</script> **team**,\nCheck `pnpm check` at https://example.test/doc.\n\n- item one\n- item two",
    );
    expect(html).toBe(
      '<p>Hi &lt;script&gt;alert(1)&lt;/script&gt; <b>team</b>,<br>Check <code>pnpm check</code> at <a href="https://example.test/doc">https://example.test/doc</a>.</p><ul><li>item one</li><li>item two</li></ul>',
    );
  });

  it("renders a pipe table with a styled header, bordered cells and escaped inline cells", () => {
    const th =
      'style="border:1px solid #999;padding:4px 8px;background:#f2f2f2;font-weight:bold;text-align:left"';
    const td = 'style="border:1px solid #999;padding:4px 8px"';
    const html = toMailHtml(
      "Status:\n\n| Item | Owner |\n|:---|---:|\n| **API** <b> | `ana` |\n| Docs |\n\nThanks",
    );
    expect(html).toBe(
      `<p>Status:</p><table style="border-collapse:collapse"><thead><tr><th ${th}>Item</th><th ${th}>Owner</th></tr></thead>` +
        `<tbody><tr><td ${td}><b>API</b> &lt;b&gt;</td><td ${td}><code>ana</code></td></tr>` +
        `<tr><td ${td}>Docs</td><td ${td}></td></tr></tbody></table><p>Thanks</p>`,
    );
  });

  it("keeps pipe text without a matching delimiter row as a paragraph", () => {
    expect(toMailHtml("| a | b |\n| c | d |")).toBe("<p>| a | b |<br>| c | d |</p>");
    expect(toMailHtml("| a | b |\n|---|")).toBe("<p>| a | b |<br>|---|</p>");
  });
});

describe("draft command", () => {
  it("saves a new SaveOnly draft to Drafts with flat recipients, resolving self", async () => {
    const { ctx } = context({ credential: true });
    const service = outlookService({
      CreateItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [
              {
                ResponseClass: "Success",
                Items: [{ ItemId: { Id: "draft-1" } }],
              },
            ],
          },
        },
      }),
      GetItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [
              {
                ResponseClass: "Success",
                Items: [
                  {
                    ItemId: { Id: "draft-1" },
                    ConversationId: { Id: "conv-draft-1" },
                    Subject: "Synthetic Draft",
                    ToRecipients: [
                      { Name: "Synthetic User", EmailAddress: "synthetic.user@example.test" },
                    ],
                    CcRecipients: [{ Name: "Bob", EmailAddress: "bob@example.test" }],
                    IsDraft: true,
                    Body: { Value: "Hello draft" },
                  },
                ],
              },
            ],
          },
        },
      }),
    });
    ctx.fetch = service.fetch;

    const { exitCode, body } = await run(
      [
        "draft",
        "--to",
        "self",
        "--cc",
        "Bob <bob@example.test>",
        "--subject",
        "Synthetic Draft",
        "--text",
        "Hello **draft**",
      ],
      ctx,
    );
    expect(exitCode).toBe(0);
    expect(body.data).toMatchObject({
      draftId: "draft-1",
      replyKind: "new",
      subject: "Synthetic Draft",
      to: [{ name: "Synthetic User", email: "synthetic.user@example.test" }],
      cc: [{ name: "Bob", email: "bob@example.test" }],
      isDraft: true,
    });
    expect(body.data["hash"]).toMatch(/^[0-9a-f]{12}$/u);

    const createCall = service.calls.find((c) => c.action === "CreateItem");
    const reqBody = createCall?.envelope["Body"] as Record<string, unknown>;
    expect(reqBody["MessageDisposition"]).toBe("SaveOnly");
    expect(reqBody["SavedItemFolderId"]).toEqual({
      ["__type"]: "TargetFolderId:#Exchange",
      BaseFolderId: { ["__type"]: "DistinguishedFolderId:#Exchange", Id: "drafts" },
    });
    const [createdMsg] = reqBody["Items"] as Record<string, unknown>[];
    expect(createdMsg?.["ToRecipients"]).toEqual([
      { Name: "Synthetic User", EmailAddress: "synthetic.user@example.test", RoutingType: "SMTP" },
    ]);
  });

  it("saves a replyAll draft with SaveOnly and reads back resolved recipients", async () => {
    const { ctx } = context({ credential: true });
    const service = outlookService({
      CreateItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [{ ResponseClass: "Success", Items: [{ ItemId: { Id: "draft-reply" } }] }],
          },
        },
      }),
      GetItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [
              {
                ResponseClass: "Success",
                Items: [
                  {
                    ItemId: { Id: "draft-reply" },
                    ConversationId: { Id: "conv-9" },
                    Subject: "Re: Original",
                    ToRecipients: [{ Name: "Alice", EmailAddress: "alice@example.test" }],
                    CcRecipients: [{ Name: "Team", EmailAddress: "team@example.test" }],
                    IsDraft: true,
                    Body: { Value: "Sounds good" },
                  },
                ],
              },
            ],
          },
        },
      }),
    });
    ctx.fetch = service.fetch;

    const { exitCode, body } = await run(
      ["draft", "--reply", "msg-orig", "--all", "--text", "Sounds good"],
      ctx,
    );
    expect(exitCode).toBe(0);
    expect(body.data).toMatchObject({
      draftId: "draft-reply",
      replyKind: "replyAll",
      subject: "Re: Original",
      to: [{ name: "Alice", email: "alice@example.test" }],
      cc: [{ name: "Team", email: "team@example.test" }],
    });
    const createCall = service.calls.find((c) => c.action === "CreateItem");
    const replyBody = (createCall?.envelope["Body"] ?? {}) as Record<string, unknown>;
    const [item] = replyBody["Items"] as Record<string, unknown>[];
    expect(item?.["__type"]).toBe("ReplyAllToItem:#Exchange");
  });

  it("rejects invalid addresses, mixed --reply/--to flags and never retries aborted drafts", async () => {
    const badAddr = await run(["draft", "--to", "not-an-email", "--subject", "Hi", "--text", "Hi"]);
    expect(badAddr.exitCode).toBe(2);
    expect(badAddr.body.error.code).toBe("usage");

    const mixed = await run(["draft", "--reply", "m1", "--to", "self", "--text", "Hi"]);
    expect(mixed.exitCode).toBe(2);

    const { ctx } = context({ credential: true });
    let calls = 0;
    ctx.fetch = () => {
      calls += 1;
      return Promise.reject(new Error("network timeout"));
    };
    const unconfirmed = await run(
      ["draft", "--to", "self", "--subject", "Test", "--text", "Body"],
      ctx,
    );
    expect(unconfirmed.exitCode).toBe(1);
    expect(unconfirmed.body.error.code).toBe("draft_unconfirmed");
    expect(calls).toBe(1);
  });
});
