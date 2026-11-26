import { describe, expect, it } from "vitest";
import { getMessage, listFolders, listMessagesPage, whoami } from "../src/api.js";
import { typed } from "../src/protocol.js";
import { ANCHOR, hasTypeKeyFirst, outlookService, SERVICE_ORIGIN } from "./helpers.js";

const session = {
  token: "synthetic-token",
  serviceOrigin: SERVICE_ORIGIN,
  anchorMailbox: ANCHOR,
};

describe("OWA API client", () => {
  it("places __type first on every typed object and sends ImmutableId preference", async () => {
    expect(hasTypeKeyFirst(typed("FindItemRequest", { Traversal: "Shallow" }))).toBe(true);
    const service = outlookService();
    await listMessagesPage(service.fetch, session, {
      folder: "inbox",
      offset: 0,
      max: 20,
      filter: "All",
    });
    expect(service.calls).toHaveLength(1);
    expect(service.calls[0]?.headers["prefer"]).toBe('IdType="ImmutableId"');
    expect(service.calls[0]?.headers["x-anchormailbox"]).toBe(ANCHOR);
  });

  it("refuses requests outside trusted Outlook origins", async () => {
    const service = outlookService();
    await expect(
      whoami(service.fetch, { ...session, serviceOrigin: "https://example.test" }),
    ).rejects.toMatchObject({ code: "outlook_error" });
    expect(service.calls).toHaveLength(0);
  });

  it("treats both HTTP 401 and Exchange 440 as authentication failures", async () => {
    for (const status of [401, 440]) {
      const service = outlookService({
        GetOwaUserConfiguration: () => new Response(null, { status }),
      });
      await expect(whoami(service.fetch, session)).rejects.toMatchObject({
        code: "authentication_failed",
      });
    }
  });

  it("maps ResponseClass Error items to safe errors without echoing server MessageText", async () => {
    const notFound = outlookService({
      GetItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [
              {
                ResponseClass: "Error",
                ResponseCode: "ErrorItemNotFound",
                MessageText: "Sensitive internal detail",
              },
            ],
          },
        },
      }),
    });
    await expect(getMessage(notFound.fetch, session, "missing-id")).rejects.toMatchObject({
      code: "mail_not_found",
    });

    const fault = outlookService({
      GetItem: () => ({
        Body: {
          ResponseMessages: {
            Items: [
              {
                ResponseClass: "Error",
                ResponseCode: "ErrorInternalServerTransientError",
                MessageText: "Sensitive internal detail",
              },
            ],
          },
        },
      }),
    });
    const error = await getMessage(fault.fetch, session, "id").catch((e: unknown) => e);
    expect(JSON.stringify(error)).not.toContain("Sensitive internal detail");
  });

  it("suppresses HTML sign-in bodies on malformed 200 responses", async () => {
    const html = outlookService({
      GetOwaUserConfiguration: () =>
        new Response("<html>secret-page-token</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    });
    const error = await whoami(html.fetch, session).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "outlook_schema" });
    expect(JSON.stringify(error)).not.toContain("secret-page-token");
  });

  it("follows FindFolder pagination until IncludesLastItemInRange is true", async () => {
    let page = 0;
    const service = outlookService({
      FindFolder: () => {
        page += 1;
        return {
          Body: {
            ResponseMessages: {
              Items: [
                {
                  ResponseClass: "Success",
                  RootFolder: {
                    IncludesLastItemInRange: page >= 2,
                    IndexedPagingOffset: page,
                    Folders: [{ FolderId: { Id: `f-${page}` }, DisplayName: `Folder ${page}` }],
                  },
                },
              ],
            },
          },
        };
      },
    });
    const folders = await listFolders(service.fetch, session);
    expect(folders).toHaveLength(2);
    expect(service.calls).toHaveLength(2);
  });
});
