// Pi has no permission rules; this applies the same deny/ask rules that
// `clerkhand-teams setup claude` writes for Claude Code. A cooperative boundary, not a sandbox.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { restriction } from "../../packages/teams/src/permissions.ts";

export default function clerkhandGuard(pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    // The browser driver can reach the authenticated profile; only clerkhand may run it.
    if (event.toolName.startsWith("agent_browser")) {
      return { block: true, reason: "agent-browser is denied in clerkhand; use clerkhand-teams." };
    }
    // bash, bg_run, interactive_shell and similar tools all take a `command` string.
    const { command } = event.input as { command?: unknown };
    if (typeof command !== "string") {
      return;
    }
    const kind = restriction(command);
    if (kind === "deny") {
      return { block: true, reason: `Denied by clerkhand permissions: ${command}` };
    }
    if (kind === "ask") {
      const ok = ctx.hasUI && (await ctx.ui.confirm("Allow this command?", command));
      if (!ok) {
        return { block: true, reason: "The user did not approve this command." };
      }
    }
  });
}
