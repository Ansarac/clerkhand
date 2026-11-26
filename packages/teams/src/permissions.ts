import { fileURLToPath } from "node:url";
import type { PermissionRules } from "@clerkhand/core";

export const BIN = "clerkhand-teams";
export const SKILL_NAME = "clerkhand-teams";
export const ALLOWED_COMMANDS = [
  "auth status",
  "auth refresh",
  "status",
  "whoami",
  "chats",
  "read",
  "find",
  "wait",
  "draft",
] as const;
/** Visible to others; every call needs approval. */
export const ASK_COMMANDS = ["send"] as const;
export const DISABLED_COMMANDS = ["edit", "delete", "undo-delete"] as const;

/** Prefix rules are a cooperative agent boundary; arbitrary shell/code access requires a sandbox. */
export const PERMISSIONS: PermissionRules = {
  allow: ALLOWED_COMMANDS.map((command) => `Bash(${BIN} ${command} *)`),
  ask: ASK_COMMANDS.map((command) => `Bash(${BIN} ${command} *)`),
  deny: [
    ...DISABLED_COMMANDS.map((command) => `Bash(${BIN} ${command} *)`),
    // The browser driver can reach the authenticated profile; only clerkhand may run it.
    ...["", "npx ", "pnpm exec ", "pnpm dlx ", "npm exec ", "bunx "].map(
      (runner) => `Bash(${runner}agent-browser *)`,
    ),
    "Bash(node *agent-browser*)",
  ],
};

const SEPARATORS = /&&|\|\||[;|&\n]/u;
const BASH_RULE = /^Bash\((?<body>.*)\)$/u;
const REGEX_SPECIALS = /[.+?^${}()|[\]\\]/gu;

/**
 * Which deny or ask rule a shell command hits, read the way Claude Code reads `Bash(...)` rules,
 * for agents without their own permission rules (the pi guard in `.pi/extensions`).
 */
export function restriction(
  command: string,
  rules: PermissionRules = PERMISSIONS,
): "deny" | "ask" | undefined {
  const segments = command
    .split(SEPARATORS)
    .map((segment) => segment.trim())
    .filter(Boolean);
  for (const kind of ["deny", "ask"] as const) {
    const patterns = rules[kind].map(toRegExp);
    if (segments.some((segment) => patterns.some((pattern) => pattern.test(segment)))) {
      return kind;
    }
  }
  return undefined;
}

/** `Bash(a b *)` matches `a b` alone or followed by arguments; any other `*` matches anything. */
function toRegExp(rule: string): RegExp {
  const body = BASH_RULE.exec(rule)?.groups?.["body"] ?? rule;
  const [head, tail] = body.endsWith(" *") ? [body.slice(0, -2), "(?: .*)?"] : [body, ""];
  const escaped = head.replace(REGEX_SPECIALS, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}${tail}$`, "su");
}

export function skillPath(): string {
  return fileURLToPath(new URL(`../skills/${SKILL_NAME}/SKILL.md`, import.meta.url));
}
