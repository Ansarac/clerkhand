import { fileURLToPath } from "node:url";
import { AGENT_BROWSER_DENIES, type PermissionRules } from "@clerkhand/core";

export const BIN = "clerkhand-outlook";
export const SKILL_NAME = "clerkhand-outlook";
export const ALLOWED_COMMANDS = [
  "auth status",
  "auth refresh",
  "status",
  "whoami",
  "folders",
  "messages",
  "read",
  "thread",
  "find",
  "draft",
] as const;
/** Modifies mailbox state or writes untrusted attachments to disk (or opens a calendar file); every call needs approval. */
export const ASK_COMMANDS = ["mark", "flag", "move", "archive", "attachments"] as const;
/** Permanently forbidden; staged M4 `send` stays out of `deny` so upgrades need no manual edit. */
export const DISABLED_COMMANDS = ["delete", "rules"] as const;
export const UNIMPLEMENTED_WRITES = [...DISABLED_COMMANDS, "send", "reply", "forward"] as const;

/** Prefix rules are a cooperative agent boundary; arbitrary shell/code access requires a sandbox. */
export const PERMISSIONS: PermissionRules = {
  allow: ALLOWED_COMMANDS.map((command) => `Bash(${BIN} ${command} *)`),
  ask: ASK_COMMANDS.map((command) => `Bash(${BIN} ${command} *)`),
  deny: [
    ...DISABLED_COMMANDS.map((command) => `Bash(${BIN} ${command} *)`),
    ...AGENT_BROWSER_DENIES,
  ],
};

export function skillPath(): string {
  return fileURLToPath(new URL(`../skills/${SKILL_NAME}/SKILL.md`, import.meta.url));
}
