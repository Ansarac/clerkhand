import {
  whoami as apiWhoami,
  getMessage,
  getThread,
  listFolders,
  listMessagesPage,
  type ViewFilter,
} from "../api.js";
import { type Command, limit, parse, usage } from "../context.js";
import {
  compactFolders,
  compactMessageDetail,
  compactMessageSummary,
  compactThread,
  itemTarget,
  resolveFolder,
  withReadSession,
} from "../read.js";

const MAX_NAME_LENGTH = 512;

export const whoami: Command = async (args, ctx) => {
  parse(args, {});
  const identity = await withReadSession(ctx, (session) => apiWhoami(ctx.fetch, session));
  return {
    displayName: identity.displayName.slice(0, MAX_NAME_LENGTH),
    email: identity.email.slice(0, MAX_NAME_LENGTH),
    timeZone: identity.timeZone.slice(0, MAX_NAME_LENGTH),
    verified: true,
  };
};

export const folders: Command = (args, ctx) => {
  parse(args, {});
  return withReadSession(ctx, async (session) =>
    compactFolders(await listFolders(ctx.fetch, session)),
  );
};

export const messages: Command = (args, ctx) => {
  const { values } = parse(args, {
    options: {
      folder: { type: "string" },
      limit: { type: "string" },
      unread: { type: "boolean" },
      flagged: { type: "boolean" },
      ["to-me"]: { type: "boolean" },
    },
  });
  const count = limit(values.limit);
  const filters: ViewFilter[] = [];
  if (values.unread) {
    filters.push("Unread");
  }
  if (values.flagged) {
    filters.push("Flagged");
  }
  if (values["to-me"]) {
    filters.push("ToOrCcMe");
  }
  if (filters.length > 1) {
    throw usage("Choose at most one of --unread, --flagged or --to-me.");
  }
  const filter: ViewFilter = filters[0] ?? "All";
  return withReadSession(ctx, async (session) => {
    const { folderId, label } = await resolveFolder(ctx.fetch, session, values.folder);
    const page = await listMessagesPage(ctx.fetch, session, {
      folder: folderId,
      offset: 0,
      max: count,
      filter,
    });
    return {
      folder: label,
      ...(page.total === undefined ? {} : { total: page.total }),
      messages: page.items.slice(0, count).map(compactMessageSummary),
      truncated: !page.includesLast || page.items.length > count,
    };
  });
};

export const read: Command = (args, ctx) => {
  const { positionals } = parse(args, { allowPositionals: true });
  const [target] = positionals;
  if (positionals.length !== 1 || !target) {
    throw usage("Usage: clerkhand-outlook read <message-id>");
  }
  const id = itemTarget(target, "message");
  return withReadSession(ctx, async (session) =>
    compactMessageDetail(await getMessage(ctx.fetch, session, id)),
  );
};

export const thread: Command = (args, ctx) => {
  const { positionals } = parse(args, { allowPositionals: true });
  const [target] = positionals;
  if (positionals.length !== 1 || !target) {
    throw usage("Usage: clerkhand-outlook thread <conversation-id>");
  }
  const conversationId = itemTarget(target, "conversation");
  return withReadSession(ctx, async (session) =>
    compactThread(conversationId, await getThread(ctx.fetch, session, conversationId)),
  );
};
