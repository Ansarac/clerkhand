# pi setup

`@clerkhand/teams` and `@clerkhand/outlook` are also [pi](https://github.com/earendil-works/pi) packages: each brings its skill and a guard extension (`dist/pi.js`). Install them once for every pi session:

```sh
pi install "$(npm root -g)/@clerkhand/teams"     # release installed with npm install -g
pi install "$(npm root -g)/@clerkhand/outlook"
pi install ./packages/teams                      # source checkout, after pnpm build
pi install ./packages/outlook
```

The skills are user-invoked, so their descriptions stay out of every system prompt: load one with `/skill:clerkhand-teams` or `/skill:clerkhand-outlook` before asking about chats or mail. The guards apply either way.

A local path is loaded in place, so upgrading or rebuilding the package updates pi too. In this checkout, `.pi/settings.json` declares both packages for the project; pi loads them once.

Pi has no permission rules of its own. Each guard applies the deny and ask rules of `setup claude` to the `command` of every tool call (`bash`, `bg_run`, `interactive_shell`, ...) and to text typed or pasted into `interactive_shell`: it blocks disabled writes and direct `agent-browser` commands and asks before approval-gated actions (`send` in Teams; `mark`, `flag`, `move`, `archive`, `attachments` in Outlook), which are blocked without a UI. Pi's `agent_browser*` tools stay usable, except with clerkhand's `teams-auth` and `outlook-auth` profiles. Like the Claude rules, this is a cooperative boundary, not a sandbox (see [security limits](security.md#agent-permissions)).

Run `/reload` in open sessions after installing.
