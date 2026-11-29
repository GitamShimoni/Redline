# Redline

Review what Claude writes, **line by line, inside your own editor**. Every change Claude makes shows up in the file with **✓ Accept** and **✕ Reject** above it, removed code as red rows, and each worktree in its own color. Above Claude's prompt, a band tells you what's waiting, what was done, and lets you accept it all.

Redline is two parts that work together:

- **Redline for VS Code / Cursor** (this extension): the review itself.
- **Redline for Claude Code** (`claude-plugin/`): takes a snapshot of each file before Claude first edits it, shows the band above the prompt, and tells Claude how review works.

## How it works

- Just before Claude first edits a file, Redline saves how it looked: the **baseline**. Changes Claude makes with shell commands are caught too.
- **Pending** = the file differs from its baseline. Your own uncommitted work never shows up, in a main checkout or a worktree.
- **Accept** moves the baseline forward by that change; your file isn't touched. It's also staged in git when git's staged version is still the old one (`redline.stageOnAccept`).
- **Reject** puts the baseline lines back through the editor, so **Cmd+Z undoes it**.
- **History** lists every accept and reject, with **↶ Undo** on each.

## Install

You need Node.js 20.19+ (or 22.12+), git, Claude Code (`claude`), and VS Code and/or Cursor.

```bash
git clone <this repo> redline
cd redline
npm run setup
```

`npm run setup` builds the extension, installs it into every VS Code and Cursor it finds, turns on rich mode (Cursor-style blocks with real buttons), installs the Claude plugin, and remembers the folder for updates. Then:

1. **Quit your editor completely** (Cmd+Q on Mac / close every window on Windows & Linux) and open it again. A window reload isn't enough for rich mode.
2. In Claude sessions that were already open, type `/reload-plugins`.
3. Optional: Redline sidebar → **Controls** → **Claude usage**.

**Update:** `git pull && npm run setup`, then quit and reopen the editor. (After rebuilding, Controls → **Editor extension: update** / **Claude plugin: update** can also install from your updates folder.)

Without the script: clone this repo (needed for the Claude plugin), install the built `redline-<version>.vsix` via Extensions → `⋯` → **Install from VSIX…**, and point Controls → **Updates folder** to your clone. If anything is missing, the **Controls** panel says so and fixes it in one click.

## Every day

- Run Claude as usual, or start a task in its own worktree: **＋ New task** at the top of the Review panel (`claude --worktree <name>`).
- **The band above Claude's prompt** follows what Claude is doing:
  - `Claude is editing · 2 files so far` while it works,
  - `4 files to review` with each worktree in its color, **Review** (opens the editor) and **Accept all** (asks once more, then accepts; undo it in History),
  - `✓ All reviewed` when everything is decided.

  Under it, one line says what Claude did (its own summary of the turn). **▾ / ▸** shows or hides that line.

- **In the editor:** each change has its block. The review bar at the bottom right moves between changes and files; when a file is done, the next one opens.
- **Reviews waiting elsewhere:** on a file with nothing to review, a banner above its first line lists each worktree waiting (click one to review it), **Continue review ›**, and **⏸** to pause one (rich mode).
- **Pause a review:** a paused worktree is skipped by next / previous file, auto-advance and the banner; its changes still show when you open its files. Pause / resume with ⏸ / ▶ on its row in the Review panel, or tick the ones to go through with **Choose which reviews to go through** (panel title or command palette). Every window sees the same.
- **The Redline sidebar:** **Review** (repository → session → file → change, with counts and risk), **History**, **Pull requests** (→ main and → staging), **Worktrees** (clean up merged ones), **Controls**.

|                         | Mac       | Windows / Linux           |
| ----------------------- | --------- | ------------------------- |
| Accept change at cursor | ⌥⌘Y       | Ctrl+Alt+Y                |
| Reject change at cursor | ⌥⌘N       | Ctrl+Alt+N                |
| Next / previous change  | ⌥] / ⌥[   | Alt+] / Alt+[             |
| Next / previous file    | ⌥⇧] / ⌥⇧[ | Alt+Shift+] / Alt+Shift+[ |
| List of changes         | ⌥⌘R       | Ctrl+Alt+R                |
| Turn Redline on / off   | ⌥⌘⇧O      | Ctrl+Alt+Shift+O          |

Markdown and plan files: a rendered preview can't show buttons, so the status bar offers **Review changes in <file>**, which opens the source at the first change.

## Your own picture in the band

Controls → **Band picture** → choose an `.svg`, `.png` or `.jpg` (up to about 85 KB; 64×64 is plenty). Or put it at `~/.claude/inline-review/avatar.svg` (or `.png` / `.jpg`) yourself. Claude shows it within 15 seconds. Choose **Back to the Redline mark** to undo.

## In Claude

`/redline` shows what's pending, `/redline open` opens the editor, `/redline editor cursor|code` picks which one, `/redline off|on` is the switch.

## Turn it off

One switch turns Redline off in the editor and in Claude at once: `/redline off`, the ⏻ button in the sidebar, or ⌥⌘⇧O. Nothing in git or your files changes.

## Develop

```bash
npm ci
npm run check      # lint, format, types, tests
npm run package    # redline-<version>.vsix
```
