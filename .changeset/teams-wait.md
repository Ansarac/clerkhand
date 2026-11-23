---
"@clerkhand/teams": minor
---

`wait <chat-id>` blocks until someone else writes in the chat, polling with GET requests every 15 seconds while the chat is active, slowing to 1 and then 5 minutes as it goes quiet, and returns the new messages; `wait_timeout` reports where to resume.
