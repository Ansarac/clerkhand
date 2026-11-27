import { ClerkhandError } from "@clerkhand/core";
import { listFolders } from "../api.js";
import { type Command, parse, usage } from "../context.js";
import { compactFolders, itemTarget, resolveFolder, withReadSession } from "../read.js";
import { type FlagStatus, moveMessage, setMessageFlag, setMessageRead } from "../triage-api.js";

const MARK_USAGE = "Usage: clerkhand-outlook mark <message-id> --read|--unread";
const FLAG_USAGE = "Usage: clerkhand-outlook flag <message-id> [--complete|--clear]";
const MOVE_USAGE = "Usage: clerkhand-outlook move <message-id> --folder <folder>";
const ARCHIVE_USAGE = "Usage: clerkhand-outlook archive <message-id>";
const FORBIDDEN_WELL_KNOWN = new Set(["deleteditems", "outbox"]);
const SAFE_WELL_KNOWN = new Set(["inbox", "archive", "drafts", "sentitems", "junkemail"]);

export const mark: Command = (args, ctx) => {
  const { values, positionals } = parse(args, {
    allowPositionals: true,
    options: { read: { type: "boolean" }, unread: { type: "boolean" } },
  });
  const [target] = positionals;
  if (positionals.length !== 1 || !target || Boolean(values.read) === Boolean(values.unread)) {
    throw usage(MARK_USAGE);
  }
  const id = itemTarget(target, "message");
  const isRead = Boolean(values.read);
  return withReadSession(ctx, async (session) => {
    await setMessageRead(ctx.fetch, session, id, isRead);
    return { id, unread: !isRead };
  });
};

export const flag: Command = (args, ctx) => {
  const { values, positionals } = parse(args, {
    allowPositionals: true,
    options: { complete: { type: "boolean" }, clear: { type: "boolean" } },
  });
  const [target] = positionals;
  if (positionals.length !== 1 || !target || (values.complete && values.clear)) {
    throw usage(FLAG_USAGE);
  }
  const id = itemTarget(target, "message");
  let status: FlagStatus = "Flagged";
  let label: "flagged" | "complete" | "none" = "flagged";
  if (values.complete) {
    status = "Complete";
    label = "complete";
  } else if (values.clear) {
    status = "NotFlagged";
    label = "none";
  }
  return withReadSession(ctx, async (session) => {
    await setMessageFlag(ctx.fetch, session, id, status);
    return { id, flag: label };
  });
};

export const move: Command = (args, ctx) => {
  const { values, positionals } = parse(args, {
    allowPositionals: true,
    options: { folder: { type: "string" } },
  });
  const [target] = positionals;
  if (positionals.length !== 1 || !target || !values.folder?.trim()) {
    throw usage(MOVE_USAGE);
  }
  const id = itemTarget(target, "message");
  const folderArg = values.folder;
  return withReadSession(ctx, async (session) => {
    const { folderId, label } = await resolveFolder(ctx.fetch, session, folderArg);
    if (FORBIDDEN_WELL_KNOWN.has(folderId.toLowerCase())) {
      throw new ClerkhandError(
        "write_disabled",
        "Deleting messages (including moving to Deleted Items) is disabled.",
      );
    }
    if (!SAFE_WELL_KNOWN.has(folderId.toLowerCase())) {
      const { folders } = compactFolders(await listFolders(ctx.fetch, session));
      const matched = folders.find((f) => f.id === folderId);
      if (matched?.wellKnown && FORBIDDEN_WELL_KNOWN.has(matched.wellKnown)) {
        throw new ClerkhandError(
          "write_disabled",
          "Deleting messages (including moving to Deleted Items) is disabled.",
        );
      }
    }
    const movedId = await moveMessage(ctx.fetch, session, id, folderId);
    return { id: movedId, destination: label };
  });
};

export const archive: Command = (args, ctx) => {
  const { positionals } = parse(args, { allowPositionals: true });
  const [target] = positionals;
  if (positionals.length !== 1 || !target) {
    throw usage(ARCHIVE_USAGE);
  }
  return move([target, "--folder", "archive"], ctx);
};
