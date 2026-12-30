# Knock

Answer Claude Code permission prompts from a local page. When Claude Code needs
approval, a card appears with the full request, and you click Allow or Deny.

Needs Node 22+ and has no dependencies.

## Run it

```sh
npm run install-hook -- <project folder>   # once per project
npm start                                  # open the link it prints
```

Restart Claude Code in that project afterwards. Use a permission mode that asks,
because auto mode skips most prompts.

The hook goes into the project's `.claude/settings.local.json`. That file then
contains a token, so keep it out of git. To uninstall, delete the
`PermissionRequest` entry from it.

## How it works

```mermaid
sequenceDiagram
  Claude Code->>Server: POST /hook (request stays open)
  Server->>Page: updated list of waiting requests
  Page->>Server: allow or deny, with the request id
  Server->>Claude Code: decision
```

- **Never allows by default.** If the server is stopped, times out (9 minutes) or
  gets a bad request, it gives no decision and Claude Code asks in the terminal.
- **Two tokens.** The hook token sits in a settings file Claude can read, so it
  can only submit requests. Approving needs the page token, which is new on each
  start and only appears in the printed link.
- **Local only.** It listens on 127.0.0.1 and refuses other Host headers.
- **Questions and plans** (`AskUserQuestion`, `ExitPlanMode`) stay in the terminal.

These tokens guard against web pages and against Claude using the hook token.
They don't protect you from malware already running under your account.

`KNOCK_PORT` changes the port (default 4477). Set it for both commands.

## Test

```sh
npm test
```
