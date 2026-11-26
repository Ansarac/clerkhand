// pi extension shipped with this package (see the `pi` key in package.json). Pi has no permission
// rules of its own; this applies the deny/ask rules that `setup claude` writes for Claude Code.
// A cooperative boundary, not a sandbox.
import { createPiGuard } from "@clerkhand/core";
import { PERMISSIONS } from "./permissions.js";

export const guard = createPiGuard(PERMISSIONS, "Teams/Outlook");

// biome-ignore lint/style/noDefaultExport: pi loads an extension from its default export.
export default function clerkhandGuard(pi: {
  on: (event: "tool_call", handler: typeof guard) => void;
}): void {
  pi.on("tool_call", guard);
}
