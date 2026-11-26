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
/** Shell text in tool inputs: commands (bash, bg_run, ...) and text typed into interactive_shell. */
const SHELL_FIELDS = ["command", "input", "inputPaste"] as const;

export async function guard(call: ToolCall, ctx: GuardContext): Promise<Blocked | undefined> {
  const input = (call.input ?? {}) as Record<string, unknown>;
  // pi's own browser tools stay usable, but never against the authenticated profile.
  if (call.toolName.startsWith("agent_browser")) {
    return CLERKHAND_PROFILE.test(JSON.stringify(input))
      ? { block: true, reason: "clerkhand's Teams profile is reachable only through clerkhand." }
      : undefined;
  }
  const texts = SHELL_FIELDS.map((field) => input[field]).filter(
    (value): value is string => typeof value === "string",
  );
  const denied = texts.find((text) => restriction(text) === "deny");
  if (denied !== undefined) {
    return { block: true, reason: `Denied by clerkhand permissions: ${denied}` };
  }
  const asked = texts.find((text) => restriction(text) === "ask");
  const approved =
    asked === undefined || (ctx.hasUI && (await ctx.ui.confirm("Allow this command?", asked)));
  return approved ? undefined : { block: true, reason: "The user did not approve this command." };
}

// biome-ignore lint/style/noDefaultExport: pi loads an extension from its default export.
export default function clerkhandGuard(pi: {
  on: (event: "tool_call", handler: typeof guard) => void;
}): void {
  pi.on("tool_call", guard);
}
