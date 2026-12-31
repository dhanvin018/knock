# Knock

See every running Claude Code session from the Windows taskbar: what it is doing, and what it
needs from you. Allow or deny commands, answer questions, steer a session or queue its next prompt.

<img src="docs/knock.gif" width="640" alt="A sleeping beaver on the taskbar. The words 'knock knock' pop up, a click opens the list of sessions, a command is allowed, and a message is sent to steer the session.">

*Knock's own windows with made-up sessions, on a drawn desktop.*

## Install it

For 64-bit Windows 10 or 11, with [Claude Code](https://code.claude.com/docs) already set up.

1. Download `Knock-Setup-<version>.exe` from the
   **[latest release](https://github.com/dhanvin018/knock/releases/latest)** and run it. It needs no administrator rights, and nothing else installed.
2. Windows may say it protected your PC, because the installer isn't signed. Choose
   **More info**, then **Run anyway**.
3. Choose **Connect** when Knock asks, and restart Claude Code sessions that are already open.

The tray menu can disconnect Knock or stop it starting with Windows. Uninstall it under
Settings > Apps; that also removes its hooks from Claude Code. Running a newer installer
updates it.

## Run it from the source

Needs Node 22+ on the PATH. The server and page have no dependencies; the popup uses Electron.

```sh
npm run install-hook -- --all    # once: connects every project
npm install                      # once, for the popup
npm run popup                    # or: npm start, for a browser page
```

Run one or the other, since they use the same port. Sessions that are already open may need a
restart before you can control them. Use a permission mode that asks, because auto mode skips
most prompts.

`install-hook` keeps your other settings and saves a copy next to the file first. Use a project
folder instead of `--all` to connect just one project, and add `--remove` to undo it. The hooks
point at this folder, so run it again if you move it.

To have Tapper there all the time, tick **Start with Windows** in the tray menu.

## Sessions

Click Tapper to see them. Those that need you come first.

<img src="docs/sessions.png" width="445" alt="Three sessions: one needs you to allow or deny a high-risk git push, one is working with a queued message, and one is idle and shows Claude's last message.">

Questions from Claude can be answered there too:

<img src="docs/question.png" width="445" alt="A question from Claude with two options to pick from, and a box to type your own answer.">

| You see | You can |
| --- | --- |
| **Needs you**: a permission request | Allow once or deny |
| **Needs you**: a question from Claude | Pick an option, type an answer, or send it to the terminal |
| **Working**: the command running now | **Steer** (Enter): Claude reads it after the current step. **Queue** (Ctrl+Enter): sent when the turn ends |
| **Idle**: Claude's last message | Reply or send the next prompt |

- Steering that finds no further step in this turn becomes the next prompt.
- You can cancel a message until Claude has received it. Messages are kept in memory, so
  quitting Knock drops them.
- After you interrupt a session, or if Knock was closed for over 10 minutes, a message waits
  until the end of that session's next turn.
- Prompts sent to an idle session arrive as a note from you through Knock, not as typed input,
  so slash commands don't work.
- Sessions without the hooks are view only.
- You can also answer in the terminal. The card then goes away once the command has finished.
- Knock stays out of scripted runs (`claude -p` and the Agent SDK).

## The popup

Tapper the beaver always sleeps on the taskbar next to the Widgets button. When
something needs you, "knock knock" pops up above him in comic lettering for three seconds, at
most once every 30 seconds. In between, he only slaps his tail.
His box has an orange border until everything is answered. If there is no room for him on
the taskbar, the words stay just above it while something is waiting; the tray menu still
opens the panel. Neither ever covers a full-screen app.

- **Private.** You only see Tapper or "knock knock". The details open when you click either, and "Hide" or
  Alt+F4 collapses them again.
- **Compact.** Requests are a scrolling list, newest first. Each shows Claude's description,
  the command or file, and a level: **Read only**, **Takes action** or **High risk**.
- **Nothing is cut off unseen.** If a card can't show the whole request, its button says
  "Review" and shows the rest before you can allow it.
- **Open session** brings forward the Windows Terminal tab, editor or app that Claude is
  running in. If it isn't open anywhere, it opens in a new terminal. Windows only. In VS
  Code and the Claude app it raises the window, but can't pick the exact panel or chat.
- Only a click opens it, and then no button has focus, so a key you are typing can't press Allow.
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
  Claude Code->>Server: hook/relay.js: event (held open if it needs an answer)
  Server->>Page: updated sessions and requests
  Page->>Server: decision, answer or message
  Server->>Claude Code: reply to that event, or to the next one
```

Titles and states come from `claude agents --json`; the rest comes from
[hooks](https://code.claude.com/docs/en/hooks). To reach an idle session, each finished turn
leaves a small background hook behind that wakes Claude when you send something.

- **Out of the way when closed.** If Knock isn't running, the hooks exit silently.
- **Never allows by default.** If the server is stopped, times out (9 minutes) or
  gets a bad request, it gives no decision and Claude Code asks in the terminal.
- **Two tokens.** The hook token is in `~/.knock`, which Claude can read, so it
  can only report events. Approving and sending messages need the page token, which is new on each
  start and only appears in the printed link.
- **Local only.** It listens on 127.0.0.1 and refuses other Host headers.
- **Plans** (`ExitPlanMode`) are approved in the terminal.

These tokens guard against web pages and against Claude using the hook token.
They don't protect you from malware already running under your account.

`KNOCK_TASKBAR=off` keeps Tapper above the taskbar instead of on it.

`KNOCK_PORT` changes the port (default 4477). Set it for both commands.

## Test

```sh
npm test             # server and popup layout
npm run test:popup   # opens the real popup for a few seconds
```

## Release

`npm run dist` builds the installer into `dist/`. It includes the Node that runs the build, for
the hooks. To release, set the version in `package.json` and push a matching tag, such as
`v0.1.0`: GitHub Actions builds the installer and attaches it to a draft release.

## Code signing policy

Releases aren't signed yet. Knock is applying to the SignPath Foundation, and once accepted:
Free code signing provided by [SignPath.io](https://signpath.io), certificate by
[SignPath Foundation](https://signpath.org).

- Committers, reviewers and approvers: [dhanvin018](https://github.com/dhanvin018)
- GitHub Actions builds every release from the source in this repository, and an approver
  confirms each one before it is signed.

### Privacy

This program will not transfer any information to other networked systems unless specifically
requested by the user or the person installing or operating it.

Knock has no telemetry, accounts or update checks. Its server listens only on your own PC
(`127.0.0.1`). Answers and messages you send from Knock go to Claude Code, which handles them
under [Anthropic's privacy policy](https://www.anthropic.com/legal/privacy).

## Licence

[MIT](LICENSE). The installer also contains Electron and Node.js, under their own licences.

Knock is an independent project, not made or endorsed by Anthropic.
