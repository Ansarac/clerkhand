import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { ClerkhandError } from "@clerkhand/core";
import { type Command, parse, usage } from "../context.js";
import { itemTarget, withReadSession } from "../read.js";
import {
  type AttachmentMeta,
  downloadAttachmentBytes,
  fetchAttachmentToken,
  listMessageAttachments,
  MAX_ATTACHMENT_BYTES,
} from "../triage-api.js";

const ATTACHMENTS_USAGE =
  "Usage: clerkhand-outlook attachments <message-id> --save-dir <dir> [--name <filename>] [--open]";
// Saved files carry no Mark-of-the-Web, so only calendar files, whose handler shows an import dialog, may be opened.
const OPENABLE_EXTENSIONS = new Set([".ics", ".vcs"]);
const MAX_FILENAME = 120;
const MAX_EXT_LENGTH = 20;
const MAX_COLLISIONS = 100;
const PATH_SEPARATORS = /[/\\]+/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping unsafe filename characters is the point.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f<>:"|?*]+/gu;
const LEADING_DOTS = /^\.+/u;
const TRAILING_DOTS_SPACES = /[. ]+$/u;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;

/** Sanitizes an untrusted attachment name into a single safe directory entry. */
export function sanitizeFileName(raw: string): string {
  const leaf = basename(raw.normalize("NFKC").replace(PATH_SEPARATORS, "/"));
  const cleaned = leaf
    .replace(UNSAFE_CHARS, "_")
    .replace(LEADING_DOTS, "")
    .replace(TRAILING_DOTS_SPACES, "")
    .trim();
  const base = cleaned || "attachment";
  const safeDevice = WINDOWS_DEVICE.test(base) ? `_${base}` : base;
  if (safeDevice.length <= MAX_FILENAME) {
    return safeDevice;
  }
  const ext = extname(safeDevice).slice(0, MAX_EXT_LENGTH);
  const stem = safeDevice.slice(0, MAX_FILENAME - ext.length).replace(TRAILING_DOTS_SPACES, "");
  return `${stem || "attachment"}${ext}`;
}

function ensureSafeDirectory(dir: string): string {
  const resolved = resolve(dir);
  const existing = lstatSync(resolved, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) {
    throw new ClerkhandError("unsafe_path", "Destination directory must not be a symbolic link.");
  }
  mkdirSync(resolved, { recursive: true });
  if (lstatSync(resolved).isSymbolicLink()) {
    throw new ClerkhandError("unsafe_path", "Destination directory must not be a symbolic link.");
  }
  return resolved;
}

function writeUniqueFile(dir: string, fileName: string, data: Buffer): string {
  const ext = extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  for (let attempt = 0; attempt < MAX_COLLISIONS; attempt += 1) {
    const candidateName = attempt === 0 ? fileName : `${stem}-${attempt}${ext}`;
    const target = resolve(join(dir, candidateName));
    const rel = relative(dir, target);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
      throw new ClerkhandError("unsafe_path", "Refused to write outside --save-dir.");
    }
    try {
      writeFileSync(target, data, { flag: "wx" });
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        // biome-ignore lint/style/useErrorCause: suppress raw OS path diagnostics.
        throw new ClerkhandError("attachment_write_failed", "Cannot write the attachment file.");
      }
    }
  }
  throw new ClerkhandError(
    "attachment_write_failed",
    "Too many existing files with the same attachment name in --save-dir.",
  );
}

function ensureOpenable(selected: AttachmentMeta[]): void {
  if (selected.length !== 1) {
    throw new ClerkhandError(
      "open_refused",
      "--open needs exactly one file attachment; select it with --name.",
      { details: { selected: selected.map((a) => a.name) } },
    );
  }
  const [only] = selected;
  const ext = extname(sanitizeFileName(only?.name ?? "")).toLowerCase();
  if (!OPENABLE_EXTENSIONS.has(ext)) {
    throw new ClerkhandError("open_refused", "--open only opens calendar files (.ics, .vcs).");
  }
}

function ensureWithinLimit(selected: AttachmentMeta[]): void {
  const tooLarge = selected.find((a) => a.size > MAX_ATTACHMENT_BYTES);
  if (tooLarge) {
    throw new ClerkhandError(
      "attachment_too_large",
      `Attachment "${tooLarge.name}" exceeds the ${MAX_ATTACHMENT_BYTES}-byte limit.`,
    );
  }
}

function partitionAttachments(all: AttachmentMeta[], nameFilter: string | undefined) {
  if (nameFilter !== undefined) {
    const wanted = nameFilter.trim().toLowerCase();
    const matched = all.filter((a) => a.name.toLowerCase() === wanted);
    if (matched.length === 0) {
      throw new ClerkhandError(
        "attachment_not_found",
        "No attachment with that name on this message.",
        { details: { available: all.map((a) => a.name) } },
      );
    }
    const files = matched.filter((a) => a.kind === "file");
    const skipped = matched
      .filter((a) => a.kind !== "file")
      .map((a) => ({ name: a.name, reason: `${a.kind}_attachment` }));
    return { selected: files, skipped };
  }
  const skipped = all
    .filter((a) => a.kind !== "file")
    .map((a) => ({ name: a.name, reason: `${a.kind}_attachment` }));
  const files = all.filter((a) => a.kind === "file");
  const nonInline = files.filter((a) => !a.inline);
  if (nonInline.length === 0) {
    return { selected: files, skipped };
  }
  for (const inlineFile of files.filter((a) => a.inline)) {
    skipped.push({ name: inlineFile.name, reason: "inline_attachment" });
  }
  return { selected: nonInline, skipped };
}

export const attachments: Command = (args, ctx) => {
  const { values, positionals } = parse(args, {
    allowPositionals: true,
    options: {
      ["save-dir"]: { type: "string" },
      name: { type: "string" },
      open: { type: "boolean" },
    },
  });
  const [target] = positionals;
  const saveDirArg = values["save-dir"]?.trim();
  if (positionals.length !== 1 || !target || !saveDirArg) {
    throw usage(ATTACHMENTS_USAGE);
  }
  const messageId = itemTarget(target, "message");
  const saveDir = ensureSafeDirectory(saveDirArg);

  return withReadSession(ctx, async (session) => {
    const all = await listMessageAttachments(ctx.fetch, session, messageId);
    const { selected, skipped } = partitionAttachments(all, values.name);
    if (values.open) {
      ensureOpenable(selected);
    }
    ensureWithinLimit(selected);
    if (selected.length === 0) {
      return { messageId, saved: [], skipped };
    }
    const downloadToken = await fetchAttachmentToken(ctx.fetch, session);
    const saved: { name: string; path: string; size: number; contentType: string }[] = [];
    for (const att of selected) {
      const bytes = await downloadAttachmentBytes(
        ctx.fetch,
        session.userEmail,
        downloadToken,
        att.id,
      );
      const path = writeUniqueFile(saveDir, sanitizeFileName(att.name), bytes);
      saved.push({ name: att.name, path, size: bytes.byteLength, contentType: att.contentType });
    }
    const [opened] = saved;
    if (values.open && opened) {
      await ctx.openFile(opened.path);
      return { messageId, saved, skipped, opened: opened.path };
    }
    return { messageId, saved, skipped };
  });
};
