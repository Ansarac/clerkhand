import type { PermissionRules } from "./claude.js";

/** The browser driver can reach authenticated profiles; only clerkhand CLIs may run it. */
export const AGENT_BROWSER_DENIES: readonly string[] = [
  ...["", "npx ", "pnpm exec ", "pnpm dlx ", "npm exec ", "bunx "].map(
    (runner) => `Bash(${runner}agent-browser *)`,
  ),
  // The package directory or its bin script, not any path that merely contains the name.
  "Bash(node *agent-browser/*)",
  "Bash(node *agent-browser.js*)",
];

/** Quoted strings, escapes, control operators, and runs of anything else. */
const TOKENS = /'[^']*'?|"(?:\\.|[^"\\])*"?|\\.?|[;|&\n]|[^'"\\;|&\n]+/gsu;
const SEPARATOR = /^[;|&\n]$/u;
const BASH_RULE = /^Bash\((?<body>.*)\)$/u;
const REGEX_SPECIALS = /[.+?^${}()|[\]\\]/gu;

/**
 * Which deny or ask rule a shell command hits, read the way Claude Code reads `Bash(...)` rules,
 * for agents without their own permission rules (pi extensions).
 */
export function restriction(command: string, rules: PermissionRules): "deny" | "ask" | undefined {
  const segments = split(command);
  for (const kind of ["deny", "ask"] as const) {
    const patterns = rules[kind].map(toRegExp);
    if (segments.some((segment) => patterns.some((pattern) => pattern.test(segment)))) {
      return kind;
    }
  }
  return undefined;
}

/** Splits at control operators outside quotes, so quoted text such as a regex stays whole. */
function split(command: string): string[] {
  const segments = [""];
  for (const [token] of command.matchAll(TOKENS)) {
    if (SEPARATOR.test(token)) {
      segments.push("");
    } else {
      segments[segments.length - 1] += token;
    }
  }
  return segments.map((segment) => segment.trim()).filter(Boolean);
}

/** `Bash(a b *)` matches `a b` alone or followed by arguments; any other `*` matches anything. */
function toRegExp(rule: string): RegExp {
  const body = BASH_RULE.exec(rule)?.groups?.["body"] ?? rule;
  const [head, tail] = body.endsWith(" *") ? [body.slice(0, -2), "(?: .*)?"] : [body, ""];
  const escaped = head.replace(REGEX_SPECIALS, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}${tail}$`, "su");
}

/** The part of pi's tool_call event and context clerkhand guards use. */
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

/** clerkhand's dedicated profiles and agent-browser sessions carry `<tool>-auth`. */
const CLERKHAND_PROFILE = /(?:teams|outlook)-auth/iu;
/** Shell text in tool inputs: commands (bash, bg_run, ...) and text typed into interactive_shell. */
const SHELL_FIELDS = ["command", "input", "inputPaste"] as const;

export function createPiGuard(rules: PermissionRules, label: string) {
  return async function guard(call: ToolCall, ctx: GuardContext): Promise<Blocked | undefined> {
    const input = (call.input ?? {}) as Record<string, unknown>;
    // pi's own browser tools stay usable, but never against clerkhand's authenticated profiles.
    if (call.toolName.startsWith("agent_browser")) {
      return CLERKHAND_PROFILE.test(JSON.stringify(input))
        ? {
            block: true,
            reason: `clerkhand's ${label} profile is reachable only through clerkhand.`,
          }
        : undefined;
    }
    const texts = SHELL_FIELDS.map((field) => input[field]).filter(
      (value): value is string => typeof value === "string",
    );
    const denied = texts.find((text) => restriction(text, rules) === "deny");
    if (denied !== undefined) {
      return { block: true, reason: `Denied by clerkhand permissions: ${denied}` };
    }
    const asked = texts.find((text) => restriction(text, rules) === "ask");
    const approved =
      asked === undefined || (ctx.hasUI && (await ctx.ui.confirm("Allow this command?", asked)));
    return approved ? undefined : { block: true, reason: "The user did not approve this command." };
  };
}
