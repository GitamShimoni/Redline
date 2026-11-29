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

0. Get the Redline folder: copy or clone it to `~/Documents/redline` (or anywhere, then set `redline.sourceFolder` to it). Controls installs the Claude plugin from there. If there's no `redline-<version>.vsix` in it yet, build one: `npm ci && npm run package`.
1. In VS Code or Cursor: Extensions → `⋯` → **Install from VSIX…** → pick `redline-<version>.vsix`. In Cursor, quit (Cmd+Q) and reopen afterwards.
2. Open the **Redline** sidebar → **Controls** → click **Claude plugin** to install it (it runs the `claude plugin` commands in a terminal). In open Claude sessions, type `/reload-plugins`.
3. In Controls, turn on **Rich mode** (Cursor-style blocks with real buttons; one restart) and **Claude usage**.

Updates work the same way from Controls: **Editor extension: update**, **Claude plugin: update**.

## Every day

- Run Claude as usual, or start a task in its own worktree: **＋ New task** at the top of the Review panel (`claude --worktree <name>`).
- **The band above Claude's prompt** follows what Claude is doing:
  - `Claude is editing · 2 files so far` while it works,
  - `4 files to review` with each worktree in its color, **Review** (opens the editor) and **Accept all** (asks once more, then accepts; undo it in History),
  - `✓ All reviewed` when everything is decided.

  Under it, one line says what Claude did (its own summary of the turn). **▾ / ▸** shows or hides that line.
- **In the editor:** each change has its block. The review bar at the bottom right moves between changes and files; when a file is done, the next one opens.
- **The Redline sidebar:** **Review** (repository → session → file → change, with counts and risk), **History**, **Pull requests** (→ main and → staging), **Worktrees** (clean up merged ones), **Controls**.

| | Mac | Windows / Linux |
|---|---|---|
| Accept change at cursor | ⌥⌘Y | Ctrl+Alt+Y |
| Reject change at cursor | ⌥⌘N | Ctrl+Alt+N |
| Next / previous change | ⌥] / ⌥[ | Alt+] / Alt+[ |
| Next / previous file | ⌥⇧] / ⌥⇧[ | Alt+Shift+] / Alt+Shift+[ |
| List of changes | ⌥⌘R | Ctrl+Alt+R |
| Turn Redline on / off | ⌥⌘⇧O | Ctrl+Alt+Shift+O |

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
