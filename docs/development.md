# Development

Requirements: Node 26 (`.node-version`), pnpm 12 (`packageManager` in `package.json`).

```sh
pnpm install
pnpm exec lefthook install   # optional pre-commit hooks (no auto-fix)
pnpm check                   # lint + typecheck + test, same as CI
```

## Layout

- `packages/<name>/src`: source, built with `tsc -b` to `dist/`
- `packages/<name>/test`: Vitest tests (type-checked via `tsconfig.test.json`)
- `test/setup.ts`: gives every test its own temporary `CLERKHAND_HOME`

## Running the CLI locally

```sh
pnpm build
node packages/teams/dist/cli.js status
node packages/outlook/dist/cli.js status
```

To put `clerkhand-teams` and `clerkhand-outlook` on PATH (pnpm 12 has no `link --global`; on Git Bash use `cygpath -m "$PWD"` instead of `$(pwd)`):

```sh
pnpm setup                                          # once: adds PNPM_HOME to PATH, then open a new terminal
pnpm add -g "link:$(pwd)/packages/teams"            # symlink, so rebuilds take effect
pnpm add -g "link:$(pwd)/packages/outlook"
```

The repo's `.claude/settings.json` (Claude Code) and the packages' pi guards (`packages/*/src/pi.ts`, declared in `.pi/settings.json`) allow authentication, reads and drafts, ask on approval-gated actions, and deny disabled writes and direct browser access. Each CLI uses the real data directory unless `CLERKHAND_HOME` is set. Live write checks follow `AGENTS.md` (Teams self-chat or Outlook `Drafts` / own mailbox, only when asked).

## Authentication and upstream integration

Each tool package owns a dedicated profile and managed credential file (`teams-auth`, `outlook-auth`), sharing OS-level ACL/mode, lock and guard primitives from `@clerkhand/core`. Built-in HTTP clients enforce fixed endpoint origins and action boundaries; do not restore the archived UI backend. Tests use synthetic JWT claims and payloads, hand-written browser and `fetch` fakes and temporary data directories.

An authenticated credential must pass online identity verification before atomic replacement (`discover` for Teams, `GetOwaUserConfiguration` for Outlook). Authentication errors, file ownership, permissions, cleanup and output suppression are observable test invariants. On Windows, validate ACL behavior as well as Unix mode checks in CI.

## Conventions

- **Lint/format:** Biome with every stable rule group on. Each exception in `biome.jsonc` states its reason.
- **Types:** `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`.
- **Tests:** sentence-style names; hand-written fakes over mocking libraries; synthetic fixtures only, never real chat content.
- **Dependencies:** latest stable releases, but pnpm's minimum release age stays on; a release younger than the cutoff waits. Dependency build scripts are opt-in (`allowBuilds` in `pnpm-workspace.yaml`).
- **Changes:** add a changeset (`pnpm changeset`) for anything that affects a published package.
