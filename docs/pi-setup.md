# pi setup

In this checkout, [pi](https://github.com/earendil-works/pi) needs no setup step. After you trust the project, it loads:

- `AGENTS.md`: the project rules (`CLAUDE.md` only imports it for Claude Code);
- `.pi/settings.json`: the Teams skill straight from `packages/teams/skills/`;
- `.pi/extensions/clerkhand-guard.ts`: the deny and ask rules from `packages/teams/src/permissions.ts`, the ones `setup claude` installs.

Pi has no permission rules of its own, so the guard checks the `command` of every tool call (`bash`, `bg_run`, `interactive_shell`, ...). It blocks edit, delete, restore and direct `agent-browser` calls, as well as pi's `agent_browser*` tools, and asks before each `send`. Without a UI, `send` is blocked. Like the Claude rules, this is a cooperative boundary, not a sandbox (see [security limits](security.md#agent-permissions)).

Run `/reload` after changing these files.
