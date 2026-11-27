import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { sanitizeFileName } from "../src/commands/attachments.js";
import { main } from "../src/main.js";
import type { Fetch } from "../src/protocol.js";
import { MAX_ATTACHMENT_BYTES } from "../src/triage-api.js";
import { context, hasTypeKeyFirst, outlookService } from "./helpers.js";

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

describe("sanitizeFileName", () => {
  it("strips path traversal, leading dots, Windows device names and unsafe characters", () => {
    expect(sanitizeFileName("../../.ssh/authorized_keys")).toBe("authorized_keys");
    expect(sanitizeFileName("..\\..\\secret\\invoice.pdf")).toBe("invoice.pdf");
    expect(sanitizeFileName(".env")).toBe("env");
    expect(sanitizeFileName("CON.txt")).toBe("_CON.txt");
    expect(sanitizeFileName('bad<>:"|?*\nname.pdf. ')).toBe("bad_name.pdf");
    expect(sanitizeFileName("...")).toBe("attachment");
  });
});

describe("attachments command", () => {
  it("downloads file attachments via short-lived token without sending Bearer to attachments.office.net, and avoids overwriting", async () => {
    const { ctx } = context({ credential: true });
    const saveDir = join(ctx.paths.root, "downloads");
    mkdirSync(saveDir, { recursive: true });
    writeFileSync(join(saveDir, "invoice.pdf"), "existing");

    const downloadCalls: { url: string; headers: Record<string, string> }[] = [];
    const owa = outlookService({
      GetItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [
              {
                ResponseClass: "Success",
                Items: [
                  {
                    ItemId: { Id: "msg-att" },
                    Attachments: [
                      {
                        ["__type"]: "FileAttachment:#Exchange",
                        AttachmentId: { Id: "att-1" },
                        Name: "../invoice.pdf",
                        ContentType: "application/pdf",
                        Size: 12,
                        IsInline: false,
                      },
                      {
                        ["__type"]: "FileAttachment:#Exchange",
                        AttachmentId: { Id: "att-inline" },
                        Name: "logo.png",
                        ContentType: "image/png",
                        Size: 8,
                        IsInline: true,
                      },
                      {
                        ["__type"]: "ReferenceAttachment:#Exchange",
                        AttachmentId: { Id: "att-link" },
                        Name: "deck.pptx",
                        Size: 100,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      }),
    });

    const customFetch: Fetch = (input, init) => {
      const url = new URL(String(input));
      const headers = Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
          k.toLowerCase(),
          v,
        ]),
      );
      if (url.searchParams.get("action") === "GetAttachmentDownloadToken") {
        const raw = JSON.parse(String(init?.body ?? "{}"));
        expect(hasTypeKeyFirst(raw)).toBe(true);
        expect(raw).not.toHaveProperty("Header");
        return Promise.resolve(Response.json("synthetic-download-jwt"));
      }
      if (url.origin === "https://attachments.office.net") {
        downloadCalls.push({ url: url.href, headers });
        return Promise.resolve(new Response("pdf-contents", { status: 200 }));
      }
      return owa.fetch(input, init);
    };
    ctx.fetch = customFetch;

    const { exitCode, body } = await run(["attachments", "msg-att", "--save-dir", saveDir], ctx);
    expect(exitCode).toBe(0);
    expect(downloadCalls).toHaveLength(1);
    expect(downloadCalls[0]?.headers["x-token"]).toBe("synthetic-download-jwt");
    expect(downloadCalls[0]?.headers["authorization"]).toBeUndefined();

    const saved = body.data["saved"] as { name: string; path: string; size: number }[];
    expect(saved).toHaveLength(1);
    expect(saved[0]?.path).toBe(join(saveDir, "invoice-1.pdf"));
    expect(readFileSync(saved[0]?.path ?? "", "utf8")).toBe("pdf-contents");
    expect(readFileSync(join(saveDir, "invoice.pdf"), "utf8")).toBe("existing");
    expect(body.data["skipped"]).toEqual([
      { name: "deck.pptx", reason: "link_attachment" },
      { name: "logo.png", reason: "inline_attachment" },
    ]);
  });

  it("refuses oversized attachments before downloading", async () => {
    const { ctx } = context({ credential: true });
    const saveDir = join(ctx.paths.root, "big");
    ctx.fetch = outlookService({
      GetItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [
              {
                ResponseClass: "Success",
                Items: [
                  {
                    ItemId: { Id: "msg-big" },
                    Attachments: [
                      {
                        ["__type"]: "FileAttachment:#Exchange",
                        AttachmentId: { Id: "att-big" },
                        Name: "huge.zip",
                        Size: MAX_ATTACHMENT_BYTES + 1,
                        IsInline: false,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      }),
    }).fetch;

    const { exitCode, body } = await run(["attachments", "msg-big", "--save-dir", saveDir], ctx);
    expect(exitCode).toBe(1);
    expect(body.error.code).toBe("attachment_too_large");
  });

  it("refuses symbolic-link destination directories", {
    skip: process.platform === "win32",
  }, async () => {
    const { ctx } = context({ credential: true });
    const real = join(ctx.paths.root, "real");
    const link = join(ctx.paths.root, "link");
    mkdirSync(real, { recursive: true });
    symlinkSync(real, link);
    const { exitCode, body } = await run(["attachments", "msg-1", "--save-dir", link], ctx);
    expect(exitCode).toBe(1);
    expect(body.error.code).toBe("unsafe_path");
  });
});
