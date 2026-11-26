# clerkhand

Occam's razor: the simplest thing that works. No speculative abstractions, options or dependencies.

## Safety floor (non-negotiable)

- Never send, edit or delete a message unless the user explicitly says so in this conversation. "Test it" is not permission to send.
- Live write validation runs only when the user asks for it in this conversation, and is limited to the user's own Teams self-chat or Outlook `Drafts` / own mailbox. Never send to another person or group as a test; send there only a message the user dictated or approved for that exact target (`draft` then `send --confirm`). Editing, deleting, restoring and inbox rules are not exposed.
- Never call `agent-browser` directly against a logged-in profile; go through the `clerkhand-*` CLIs.
- Never commit browser profiles, snapshots, logs or real chat or mail content. Test fixtures are synthetic.
- Only `clerkhand-teams auth refresh` and `clerkhand-outlook auth refresh` may capture the user's normal sign-in credentials from their dedicated browser profiles. Never print, manually copy or pass credentials on a command line.
- Teams and Outlook data operations go through clerkhand's own clients (`clerkhand-teams`, `clerkhand-outlook`). Never call upstream APIs with managed credentials from ad-hoc scripts, and never run `agent-browser` directly against authenticated state.
- Do not work around IT controls (conditional access, admin consent). If normal sign-in is blocked, report the failure.

## Commands

- `pnpm check`: lint, typecheck, test (same as CI)
- `pnpm build` · `pnpm test` · `pnpm format`

See `docs/development.md` for conventions.
