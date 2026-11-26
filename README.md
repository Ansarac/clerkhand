# clerkhand

Microsoft Teams and Outlook tools for AI agents. Dedicated browser profiles handle normal sign-in; small built-in clients read chats and mail (and send Teams messages only after the user confirms recipient and text). clerkhand keeps credentials local and returns bounded JSON to the agent.

> Early version, released on GitHub only (not on npm). Teams channels, editing, deleting and server search are not available; Outlook reads mail and saves unsent drafts to `Drafts` (no direct send, calendar or inbox rules).

| Package                                  | Purpose                                                               |
| ---------------------------------------- | --------------------------------------------------------------------- |
| [`@clerkhand/teams`](packages/teams)     | `clerkhand-teams`: sign-in, chats, unread, find, confirmed send       |
| [`@clerkhand/outlook`](packages/outlook) | `clerkhand-outlook`: sign-in, folders, messages, threads, find, draft |
| [`@clerkhand/core`](packages/core)       | Browser subprocess, local paths, protected storage and agent setup    |

Requires Node 26 and Microsoft Edge. Install or upgrade from the latest GitHub release:

```sh
npm install -g https://github.com/Ansarac/clerkhand/releases/latest/download/clerkhand-teams.tgz
npm install -g https://github.com/Ansarac/clerkhand/releases/latest/download/clerkhand-outlook.tgz
clerkhand-teams setup claude --write            # Claude Code skill and permission rules
clerkhand-outlook setup claude --write
pi install "$(npm root -g)/@clerkhand/teams"    # or: pi skills and guards
pi install "$(npm root -g)/@clerkhand/outlook"
clerkhand-teams auth refresh --headed --wait 180
clerkhand-outlook auth refresh --headed --wait 180
```

Complete normal Teams sign-in in the browser window. Credentials never need to be copied into a command or given to an agent. Normal tenant controls still apply.

The previous Teams UI implementation, including M1–M3 source, tests and rules, is preserved remotely under the branch and annotated tag `archive/teams-ui-m3-2026-11-17`. See [archive details](docs/teams-ui-archive.md). An interim version read data through agent-messenger; its [proposal](docs/agent-messenger-transition.md) and [validation](docs/agent-messenger-validation.md) are kept as history.

- [Overview](docs/overview.md)
- [Security model](docs/security.md)
- [Claude Code setup](docs/claude-code-setup.md)
- [pi setup](docs/pi-setup.md)
- [Teams commands](docs/teams.md) · [Outlook commands](docs/outlook.md)
- [Development](docs/development.md) · [Releasing](docs/releasing.md) · [Repository setup](docs/repository-setup.md)

[MIT](LICENSE)
