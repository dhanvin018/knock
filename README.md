# Knock

Answer Claude Code permission prompts from a desktop popup or a browser page. When Claude Code needs
approval, a card appears with the full request, and you click Allow or Deny.

Needs Node 22+. The server and page have no dependencies; the popup uses Electron.

## Run it

```sh
npm run install-hook -- <project folder>   # once per project
npm install                                # once, for the popup
npm run popup                              # or: npm start, for a browser page
```

Run one or the other, since they use the same port.

Restart Claude Code in that project afterwards. Use a permission mode that asks,
because auto mode skips most prompts.

The hook goes into the project's `.claude/settings.local.json`. That file then
contains a token, so keep it out of git. To uninstall, delete the
`PermissionRequest` entry from it.

## The popup

When a request arrives, Tapper the otter doorman pops up at the bottom left of your main
screen and knocks. After three seconds he shrinks into a spot on the taskbar next to the
Widgets button, and stays there until nothing is waiting. If there is no room on the
taskbar, he waits just above it.

- **Private.** Tapper only shows how many requests are waiting. The details and buttons
  open when you click him, and "Hide" or Alt+F4 collapses them again.
- **Compact.** Requests are a scrolling list, newest first. Each shows Claude's description,
  the command or file, and a level: **Read only**, **Takes action** or **High risk**.
- **Nothing is cut off unseen.** If a card can't show the whole request, its button says
  "Review" and shows the rest before you can allow it.
- **Open session** brings forward the Windows Terminal tab, editor or app that Claude is
  running in. If it isn't open anywhere, it opens in a new terminal. Windows only. In VS
  Code and the Claude app it raises the window, but can't pick the exact panel or chat.
- It never takes keyboard focus, so a key you are typing can't press Allow.
- It ignores clicks for 0.6 seconds after a request appears or the details open, in case
  a button lands under your cursor.
- The tray menu can send every waiting request back to the terminal, or quit.

To see it without Claude Code, run `npm run mock-knock` while Knock is running. It sends
a pretend request and prints your answer. Nothing is executed.

Use `npm run mock-knock -- --several` for a mix of requests.

### Levels

Claude Code doesn't send a risk level, so Knock works it out in `public/summary.js`. Shell
commands are never "Read only", and anything unknown is "Takes action". It is a hint based
on patterns, and can miss dangerous commands, so read the command too.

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

`KNOCK_TASKBAR=off` keeps Tapper above the taskbar instead of on it.

`KNOCK_PORT` changes the port (default 4477). Set it for both commands.

## Test

```sh
npm test             # server and popup layout
npm run test:popup   # opens the real popup for a few seconds
```
