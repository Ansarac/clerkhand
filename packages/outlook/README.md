# @clerkhand/outlook

`clerkhand-outlook` lets an AI agent read your Microsoft 365 Outlook mail: sign in through a dedicated browser profile, list folders, inspect unread and recent messages, read conversations without quote noise, and search recent mail.

```sh
npm install -g https://github.com/Ansarac/clerkhand/releases/latest/download/clerkhand-outlook.tgz
clerkhand-outlook setup claude --write          # Claude Code skill and permission rules
clerkhand-outlook auth refresh --headed --wait 180
clerkhand-outlook messages --unread
```

Requires Node 26 and Microsoft Edge (or `CLERKHAND_BROWSER`). Normal sign-in, MFA and tenant policies apply; nothing is bypassed.

See the [repository](https://github.com/Ansarac/clerkhand) for commands, the security model and limits.
