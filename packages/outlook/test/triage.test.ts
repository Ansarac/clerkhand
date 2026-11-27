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

describe("triage commands", () => {
  it("marks messages read and unread with SuppressReadReceipts and SaveOnly", async () => {
    const { ctx } = context({ credential: true });
    const service = outlookService({
      UpdateItem: () => ({
        Body: { ResponseMessages: { Items: [{ ResponseClass: "Success" }] } },
      }),
    });
    ctx.fetch = service.fetch;

    const readRes = await run(["mark", "msg-1", "--read"], ctx);
    expect(readRes.exitCode).toBe(0);
    expect(readRes.body.data).toEqual({ id: "msg-1", unread: false });

    const reqBody = service.calls[0]?.envelope["Body"] as Record<string, unknown>;
    expect(reqBody).toMatchObject({
      MessageDisposition: "SaveOnly",
      SuppressReadReceipts: true,
    });

    const bad = await run(["mark", "msg-1"], ctx);
    expect(bad.exitCode).toBe(2);
  });

  it("flags, completes and clears flags on messages", async () => {
    const { ctx } = context({ credential: true });
    const service = outlookService({
      UpdateItem: () => ({
        Body: { ResponseMessages: { Items: [{ ResponseClass: "Success" }] } },
      }),
    });
    ctx.fetch = service.fetch;

    expect((await run(["flag", "msg-1"], ctx)).body.data).toEqual({ id: "msg-1", flag: "flagged" });
    expect((await run(["flag", "msg-1", "--complete"], ctx)).body.data).toEqual({
      id: "msg-1",
      flag: "complete",
    });
    expect((await run(["flag", "msg-1", "--clear"], ctx)).body.data).toEqual({
      id: "msg-1",
      flag: "none",
    });
    expect((await run(["flag", "msg-1", "--complete", "--clear"], ctx)).exitCode).toBe(2);
  });

  it("archives and moves messages to mail folders while refusing Deleted Items", async () => {
    const { ctx } = context({ credential: true });
    const deletedFolderId = "AAMkAD00000000000000000000000000000000000000deleted";
    const service = outlookService({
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
                    },
                    {
                      FolderId: { Id: "folder-proj" },
                      ParentFolderId: { Id: "root" },
                      DisplayName: "Projects",
                      FolderClass: "IPF.Note",
                    },
                    {
                      FolderId: { Id: deletedFolderId },
                      ParentFolderId: { Id: "root" },
                      DisplayName: "Deleted Items",
                      DistinguishedFolderId: "deleteditems",
                      FolderClass: "IPF.Note",
                    },
                  ],
                },
              },
            ],
          },
        },
      }),
      MoveItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [{ ResponseClass: "Success", Items: [{ ItemId: { Id: "msg-1" } }] }],
          },
        },
      }),
    });
    ctx.fetch = service.fetch;

    const archived = await run(["archive", "msg-1"], ctx);
    expect(archived.exitCode).toBe(0);
    expect(archived.body.data).toEqual({ id: "msg-1", destination: "archive" });

    const moved = await run(["move", "msg-1", "--folder", "Projects"], ctx);
    expect(moved.exitCode).toBe(0);
    expect(moved.body.data).toEqual({ id: "msg-1", destination: "Projects" });

    // Refuses both alias "trash" and raw Exchange FolderId of Deleted Items.
    for (const forbidden of ["trash", "deleteditems", "outbox", deletedFolderId]) {
      const denied = await run(["move", "msg-1", "--folder", forbidden], ctx);
      expect(denied.exitCode).toBe(1);
      expect(denied.body.error.code).toBe("write_disabled");
    }
  });
});
