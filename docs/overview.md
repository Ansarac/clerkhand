# Overview

```mermaid
flowchart LR
  A[AI agent] --> S[clerkhand skills & guards]
  S --> T[clerkhand-teams / clerkhand-outlook]
  T --> B[agent-browser: dedicated sign-in profiles]
  B --> T
  T --> C[Private managed credentials]
  T --> W[Teams chat service / OWA service.svc]
```

`@clerkhand/core` provides the browser driver, platform paths, protected credential storage, JSON output and agent setup. `@clerkhand/teams` and `@clerkhand/outlook` capture normal browser authentication in dedicated profiles, verify it online and access data with small built-in clients that have no runtime dependency beyond core:

- **Teams (`clerkhand-teams`)** talks only to the regional Teams chat service (`{amer,emea,apac}.ng.msg.teams.microsoft.com/v1`). Its only write is a confirmed message POST to a chat (self, 1:1, group or meeting); channel IDs are refused in code.
- **Outlook (`clerkhand-outlook`)** talks to Outlook on the web's JSON service (`outlook.{cloud.microsoft,office.com,office365.com}/owa/service.svc`). Reads use a fixed action allowlist (`GetOwaUserConfiguration`, `FindFolder`, `FindItem` without `QueryString`, `GetItem`, `GetConversationItems`); writes are limited to saving unsent drafts (`CreateItem` with `SaveOnly` to `Drafts`), light triage (`UpdateItem` for read/flag state with `SuppressReadReceipts: true`, `MoveItem` excluding `Deleted Items`) and downloading file attachments via a short-lived download token from `attachments.office.net`.

Reads normally start no browser. When credentials are missing, within five minutes of expiry, or rejected by the service, clerkhand refreshes on demand. A command performs at most one refresh and one authentication-error retry. There is no background service.

Authentication opens `https://teams.cloud.microsoft/` directly and enables capture before navigation. It captures only a successful POST to the Teams HTTPS `/api/authsvc/v1.0/authz` endpoint. If the selected account is already signed in and Teams uses its encrypted Skype cache, the tool invalidates that account's two Skype cache entries and reloads once to request normal renewal, retaining SSO. Skype token expiry and the AAD identity in that same request must match the returned work-account Skype identity. The new credential must then pass a Teams identity request, which also finds the user's chat service region, before the managed file is atomically replaced. Tokens stay in memory and local protected storage.

Chat output is limited to 20 items by default, 200 maximum, and 4,000 characters per message. Fields are explicitly selected; rich text is converted to plain text, and raw response objects and HTML are omitted.

## Data directory

| Platform | Default                                                 |
| -------- | ------------------------------------------------------- |
| Windows  | `%LOCALAPPDATA%\clerkhand`                              |
| macOS    | `~/Library/Application Support/clerkhand`               |
| Linux    | `$XDG_DATA_HOME/clerkhand` (`~/.local/share/clerkhand`) |

Override with `CLERKHAND_HOME`. Teams uses `teams-auth/profile` and `teams-auth/credentials.json` (deleting legacy `teams-auth/messenger/` after refresh); Outlook uses `outlook-auth/profile` and `outlook-auth/credentials.json`. A different `CLERKHAND_HOME` gets its own browser session and account.

The data directory is private: a current-user-only Windows ACL set when the directory is created, or Unix directory mode 0700 and file mode 0600. Treat the whole directory like a password. An exclusive operation lock prevents credential changes during reads. An occupied browser profile is rejected without closing the browser.

## Scope and limits

- **Teams:** work-account authentication, chat list (self, 1:1, group and meeting chats), history, unread filtering, `find`, `wait` and confirmed sending (`draft` then `send --confirm <hash>`). Team channels, server search, edit, delete and restore are unavailable.
- **Outlook:** work-account mail authentication, folders, messages, threads (`UniqueBody`), bounded `find`, `SaveOnly` drafts in Outlook `Drafts`, attachment downloads (<= 25 MiB) and approval-gated triage (`mark`, `flag`, `move`, `archive`). Direct sending, deleting (including moving to `Deleted Items`), calendar and inbox rules are unavailable.
- No bypass of conditional access or admin approval. Changes to internal Microsoft web endpoints may break authentication or data operations.

See [archive details](teams-ui-archive.md) for restoring the UI implementation.
