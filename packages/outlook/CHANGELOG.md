# @clerkhand/outlook

## 0.5.0

### Minor Changes

- ca879b7: Render Markdown pipe tables in `draft` text as HTML tables with a bold grey header and bordered cells, styled inline for Outlook.

### Patch Changes

- @clerkhand/core@0.5.0

## 0.4.0

### Minor Changes

- 2ea1d36: Add `attachments --open`, which opens one saved `.ics`/`.vcs` attachment with the default app so the user can add it to the calendar; other files are refused before download.

### Patch Changes

- @clerkhand/core@0.4.0

## 0.3.0

### Minor Changes

- 2a8132d: Add `@clerkhand/outlook` (`clerkhand-outlook`) with dedicated browser authentication, read-only mail commands (`whoami`, `folders`, `messages`, `read`, `thread`, `find`) and `SaveOnly` draft creation (`draft`) in Outlook `Drafts`, and share protected storage and permission guards in `@clerkhand/core`.
- 4403043: Add Outlook M3 attachment downloads (`attachments`) and approval-gated triage commands (`mark`, `flag`, `move`, `archive`), refusing moves to `Deleted Items` and suppressing read receipts.

### Patch Changes

- Updated dependencies [2a8132d]
  - @clerkhand/core@0.3.0
