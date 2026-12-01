---
"@clerkhand/core": patch
"@clerkhand/teams": patch
"@clerkhand/outlook": patch
---

The pi guard no longer blocks commands that only mention agent-browser: it splits commands at control operators outside quotes only, and the node rule matches the agent-browser package directory or its bin script (`Bash(node *agent-browser/*)`, `Bash(node *agent-browser.js*)`) instead of any text containing the name. Claude Code users who ran `setup` should replace `Bash(node *agent-browser*)` in their settings with the two new rules; `setup` adds them but never removes a deny.
