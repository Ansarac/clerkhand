# pi setup

`@clerkhand/teams` is also a [pi](https://github.com/earendil-works/pi) package: it brings the Teams skill and a guard extension (`dist/pi.js`). Install it once for every pi session:

```sh
pi install "$(npm root -g)/@clerkhand/teams"   # release installed with npm install -g
pi install ./packages/teams                    # source checkout, after pnpm build
```

A local path is loaded in place, so upgrading or rebuilding the package updates pi too. In this checkout, `.pi/settings.json` declares the same package for the project; pi loads it once.

Pi has no permission rules of its own. The guard applies the deny and ask rules of `setup claude` (`packages/teams/src/permissions.ts`) to the `command` of every tool call (`bash`, `bg_run`, `interactive_shell`, ...) and to text typed or pasted into `interactive_shell`: it blocks edit, delete, restore and direct `agent-browser` commands and asks before each `send`, which is blocked without a UI. Pi's `agent_browser*` tools stay usable, except with clerkhand's `teams-auth` profile. Like the Claude rules, this is a cooperative boundary, not a sandbox (see [security limits](security.md#agent-permissions)).

Run `/reload` in open sessions after installing.
