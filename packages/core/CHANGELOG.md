# @clerkhand/core

## 0.5.0

No changes in this release.

## 0.4.0

No changes in this release.

## 0.3.0

### Minor Changes

- 2a8132d: Add `@clerkhand/outlook` (`clerkhand-outlook`) with dedicated browser authentication, read-only mail commands (`whoami`, `folders`, `messages`, `read`, `thread`, `find`) and `SaveOnly` draft creation (`draft`) in Outlook `Drafts`, and share protected storage and permission guards in `@clerkhand/core`.

## 0.2.0

No changes in this release.

## 0.1.0

### Minor Changes

- 6734b38: Replace the Teams UI backend with dedicated browser authentication and bounded, read-only workflows using pinned agent-messenger 2.43.0. Verify staged credentials before atomic replacement, protect local storage, and refresh/retry authentication at most once per command. Message writes are disabled; Skype-only authentication reports server search as unavailable. Agent setup retires obsolete clerkhand write permissions while preserving unrelated settings. The UI implementation is preserved in its remote archive branch and annotated tag.
