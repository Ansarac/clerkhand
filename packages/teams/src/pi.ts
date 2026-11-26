// pi extension shipped with this package (see the `pi` key in package.json). Pi has no permission
// rules of its own; this applies the deny/ask rules that `setup claude` writes for Claude Code.
// A cooperative boundary, not a sandbox.
import { restriction } from "./permissions.js";

/** The part of pi's tool_call event and context this guard uses. */
export interface ToolCall {
  toolName: string;
  input: unknown;
}
export interface GuardContext {
  // biome-ignore lint/style/useNamingConvention: pi's name.
  hasUI: boolean;
  ui: { confirm: (title: string, message: string) => Promise<boolean> };
}
export interface Blocked {
  block: true;
  reason: string;
}

/** clerkhand's dedicated profile and its agent-browser session both carry this name. */
const CLERKHAND_PROFILE = /teams-auth/iu;

export async function guard(call: ToolCall, ctx: GuardContext): Promise<Blocked | undefined> {
  const input = (call.input ?? {}) as { command?: unknown };
  // pi's own browser tools stay usable, but never against the authenticated profile.
  if (call.toolName.startsWith("agent_browser")) {
    return CLERKHAND_PROFILE.test(JSON.stringify(input))
      ? { block: true, reason: "clerkhand's Teams profile is reachable only through clerkhand." }
      : undefined;
  }
  // bash, bg_run, interactive_shell and similar tools all take a `command` string.
  if (typeof input.command !== "string") {
    return;
  }
  const kind = restriction(input.command);
  if (kind === "deny") {
    return { block: true, reason: `Denied by clerkhand permissions: ${input.command}` };
  }
  const approved =
    kind !== "ask" || (ctx.hasUI && (await ctx.ui.confirm("Allow this command?", input.command)));
  return approved ? undefined : { block: true, reason: "The user did not approve this command." };
}

// biome-ignore lint/style/noDefaultExport: pi loads an extension from its default export.
export default function clerkhandGuard(pi: {
  on: (event: "tool_call", handler: typeof guard) => void;
}): void {
  pi.on("tool_call", guard);
}
