# Outlook

Requires Node 26, Microsoft Edge, and a work-account Outlook on the web login permitted by your tenant. Use `CLERKHAND_BROWSER` for another installed Chromium executable. Normal login, MFA and conditional access are handled in the browser.

```sh
npm install -g https://github.com/Ansarac/clerkhand/releases/latest/download/clerkhand-outlook.tgz
clerkhand-outlook setup claude --write
clerkhand-outlook auth refresh --headed --wait 180
clerkhand-outlook whoami
clerkhand-outlook messages --unread
```

Run the same install command to upgrade. From a source checkout, use `node packages/outlook/dist/cli.js` after `pnpm install --frozen-lockfile && pnpm build` (see [development](development.md)).

| Command                                                                            | Behavior                                                                                                                   |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `auth status` / `status`                                                           | Local credential expiry check; does not prove online validity.                                                             |
| `auth refresh [--headed] [--wait N]`                                               | Capture and verify an Outlook Bearer token from the dedicated profile. Default 30 seconds; maximum 300.                    |
| `whoami`                                                                           | Verify mailbox identity online; returns display name, SMTP email and time zone.                                            |
| `folders`                                                                          | List mail folders with paths, total counts and unread counts.                                                              |
| `messages [--folder F] [--unread\|--flagged\|--to-me] [--limit N]`                 | List newest messages in folder `F` (default `inbox`), default 20, maximum 200.                                             |
| `read <message-id>`                                                                | Plain-text body, `to`/`cc` recipients and attachment metadata. Does not mark the message as read.                          |
| `thread <conversation-id>`                                                         | Conversation messages oldest first, each showing only its new text (`UniqueBody`).                                         |
| `find [query] [--folder F] [--from S] [--unread] [--since YYYY-MM-DD] [--limit N]` | Scan up to the newest 500 messages in folder `F` by subject, preview, sender or recipient without creating search folders. |
| `draft --to <addr\|self> [--cc <addr>] --subject S --text T`                       | Save a new unsent draft in Outlook `Drafts` (`SaveOnly`) and return resolved recipients and hash.                          |
| `draft --reply <message-id> [--all] --text T`                                      | Save a reply / reply-all draft in Outlook `Drafts` (`SaveOnly`) and return resolved `to`/`cc` recipients and hash.         |
| `setup claude [--scope user\|project] [--write]`                                   | Preview or apply the maintained skill and permissions.                                                                     |

Output is `{"ok":true,"data":...}` or `{"ok":false,"error":{"code","message","details?"}}`. Message bodies are limited to 4,000 characters with `textTruncated`; item limits set `truncated`; `find` sets `partial: true` when older messages in the folder were not scanned. Drafts support paragraphs, line breaks, `-`/`1.` lists, `**bold**`, `` `code` `` and bare links, and stay in Outlook `Drafts` for the user to send. Outlook access tokens last roughly 60–90 minutes and refresh automatically on demand. Calendar, direct sending, triage writes, attachment downloads and inbox rules are not available.

## Troubleshooting

| Error                                                | Action                                                                                                     |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `login_required`                                     | Run refresh with `--headed` and complete normal sign-in before the timeout.                                |
| `profile_busy`                                       | Wait for the owning operation or close the dedicated profile yourself. Do not kill someone else's browser. |
| `auth_identity_changed`                              | Use a separate `CLERKHAND_HOME` for another user or tenant. Old credentials were preserved.                |
| `credential_file_invalid`                            | Preserve the file for local investigation; never print it to an agent.                                     |
| `authentication_failed`                              | Built-in refresh/retry was exhausted or verification failed; report the error.                             |
| `auth_response_invalid`, `auth_identity_unavailable` | The internal Outlook request shape changed; report safe metadata, never raw headers or responses.          |
| `mail_not_found`                                     | The message, conversation or folder ID does not exist. Use exact IDs from `folders`, `messages` or `find`. |
| `folder_ambiguous`                                   | Multiple folders share that display name; use `details.candidates` to pick a full path or exact ID.        |
| `outlook_error`, `outlook_schema`                    | Report the safe error (status or enum code only); do not loop authentication refreshes.                    |
| `draft_unconfirmed`                                  | The draft request did not complete; check Outlook `Drafts` before creating another.                        |
| `write_disabled`                                     | Direct sending, mailbox changes and inbox rules are unavailable; use `draft` to save in Outlook `Drafts`.  |

See [security](security.md).
