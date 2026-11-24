# Inline Review

Review an AI agent's changes **inline in VS Code or Cursor**, the way Cursor's agent works: every change is highlighted in your normal editor with **✓ Accept · ✗ Reject** above it. What you reject goes back to how it was before Claude touched it.

## How it works

- Just before Claude first edits a file, the Claude plugin saves a copy of it: the **baseline**. Changes made by shell commands Claude runs are caught too.
- **Pending** = the file differs from its baseline. Your own uncommitted work never shows up, and it works the same in a main checkout or a worktree: no fresh worktree needed.
- **Accept** moves the baseline forward by that one change. Your file isn't touched. It's also staged in git when git's staged version is still the old one (turn that off with `inlineReview.stageOnAccept`).
- **Reject** puts the baseline lines back, through the editor, so **Cmd+Z undoes it**.
- **History** (in the sidebar) lists every accept and reject, with **↶ Undo** on each.

## Use it

### The flow

1. Run 2–3 Claude sessions as usual, or start one with **＋ New task** at the top of the Review panel: name it, and Claude starts in its own worktree (`claude --worktree <name>`, in `.claude/worktrees/<name>`). Review turns on by itself wherever Claude edits. Each session is told once how review works (don't redo rejected changes, keep edits small, commit only when asked). **Inline Review: Add review notes to this repo's CLAUDE.md** writes the same notes into the repo, if you want them there for good.
2. Click **Open in editor** on Claude's band (or run **Inline Review: Open review window**). One Cursor/VS Code window opens with every worktree under review, each in **its own color** (🟦 🟩 🟧 🟪 🟥 🟨 🟫 ⬜).
3. Each change has `🟦 be-kling4  ✅ Accept  ❌ Reject  💬 Ask  ⓘ Why  ⧉ Diff` above it, and a bar in the worktree's color in the gutter (with a red notch where lines were removed). **ⓘ Why** shows why the change exists: your request and what Claude said before the edit, plus any removed lines. That card doesn't pop up by itself near the buttons, so it never covers them.
4. **💬 Ask** opens a thread under the change. **Ask** answers from a copy of the session that wrote it, so it knows why. **Fix** sends your request to that session, and the result shows up as a new change to review.
5. When a worktree is fully reviewed, the review bar shows **Open PR**. Claude commits exactly what you accepted, pushes, and opens the PR (or the extension does it, if no session is running).

### The sidebar (Inline Review icon in the activity bar)

- **Review:** everything left to review, as repository → worktree → **Claude session** (named by the request you gave it, with working/idle and context %) → file → each change. The icon shows a badge with how many changes are left, the top says "12 changes left to review in 5 files", and when you're done it says **✓ Nothing left to review**. Click a change to jump to it; ✓ / ✕ on any row accepts or rejects that change, file, session's work or worktree. The session you're reviewing right now is marked ▶ "you are here". Each change shows its **risk** (High/Medium) and **red flags** (possible secret, debug output, new TODO, swallowed error, commented-out code).
- **Controls:** everything in one place, with live status: turn review on/off, install or update the Claude plugin (runs the `claude plugin …` commands in a terminal), copy `/reload-plugins`, update the editor extension from the newest `.vsix` in your inline-review folder and reload, rich mode, usage tracking, review notes for CLAUDE.md, logs. The ⚙ at the top of the Review panel jumps there.
- **History:** every accept and reject, newest first. Hover a row and click ↶ to undo it: an undone accept is up for review again (and unstaged), an undone reject puts Claude's change back.
- **Pull requests:** open PRs of each repo, split into **→ main** and **→ staging**, with checks status. Needs the GitHub CLI (`gh`), logged in.
- **Worktrees:** every worktree with its status (`merged ✓`, `closed`, `PR open`, `dirty`, `unpushed`, `missing folder`). **Clean up** removes merged/closed ones that are clean and pushed, and prunes missing folders. It never uses `--force` and lists exactly what it will do first.

### Markdown and plan files

A rendered view (Markdown preview, a plan view) can't show Accept / Reject. When one shows a file with changes, the status bar says **Review changes in <file>** (and the preview's title bar has a ⧉ button): one click opens the source at the first change.

### Usage and context, always visible

Run **Inline Review: Set up usage tracking** once. It adds a status-line script to `~/.claude/settings.json` (your existing status line keeps working, and a backup is made). Then the status bar shows `◷ 5h 34% · wk 12%`, the Sessions view shows each session's context %, and Claude's band shows both.


### Rich mode (recommended): Cursor-style blocks with real buttons

Each change gets a block right above it, inside the file: `🟦 be-kling4  [✓ Accept ⌥⌘Y] [✕ Reject ⌥⌘N]  Ask · Why · Diff`, followed by the removed code as **red rows**, then the new code in green. It uses a VS Code API that's "proposed" (not public yet), so it needs one switch:

- Run **Inline Review: Turn on rich mode** (it also offers this once by itself). It adds `"enable-proposed-api": ["gitam.inline-review"]` to the editor's `argv.json` (`~/.vscode/argv.json` for VS Code, `~/.cursor/argv.json` for Cursor; a backup is kept).
- **Quit the editor completely (Cmd+Q) and reopen it.**

Without it, everything still works with the text buttons ("classic"). Set `inlineReview.style` to `classic` to keep those on purpose.

### Reviewing

- Added lines are tinted in the worktree's color, with the changed words brighter.
- A one-line edit shows its old version faded at the end: `⟵ was: …`.
- A dashed red line marks where code was removed. Hover it, or click **⌄ N removed** to see real red rows, or **⧉ Diff** for the full diff.
- The review bar (bottom right): `🟦 be-kling4 · ‹ File 2 of 4 ›  ↑ Change 2 of 5 ↓  ❌ Reject file  ✅ Accept file`. When you finish a file, the next one opens by itself.
- **Bigger buttons:** the buttons above changes use VS Code's `editor.codeLensFontSize` setting (try `14`). It also affects other extensions' rows, such as GitLens.

| | Mac | Windows / Linux |
|---|---|---|
| Accept change at cursor | ⌥⌘Y | Ctrl+Alt+Y |
| Reject change at cursor | ⌥⌘N | Ctrl+Alt+N |
| Next / previous change (across files) | ⌥] / ⌥[ | Alt+] / Alt+[ |
| Next / previous file | ⌥⇧] / ⌥⇧[ | Alt+Shift+] / Alt+Shift+[ |
| List of changes | ⌥⌘R | Ctrl+Alt+R |

## Install

```bash
npm ci && npm run package
code --install-extension inline-review-0.8.0.vsix      # VS Code
```

In Cursor: Extensions view → `⋯` → **Install from VSIX…** → pick the `.vsix`.

### The Claude Code plugin (required for v2 features)

The `claude-plugin/` folder is a small Claude Code mod. When a repo with review on has pending changes, it shows `◇ 3 files to review in your editor · +12 −4  [Open in editor]` above the prompt, and a toast when Claude's turn ends.

```bash
claude plugin marketplace add /path/to/inline-review
claude plugin install inline-review@inline-review
```

Then run `/reload-plugins` in open sessions (or `claude plugin marketplace update inline-review` first, when updating). `/inline-review` shows what's pending per worktree, `/inline-review open` opens the review window, `/inline-review editor cursor` makes it open in Cursor (the default is `code`), and `/inline-review off|on` is the kill switch. It needs a Claude Code version that supports mods (2.1.287+), like Overwatch.

## Turn it off (kill switch)

One switch turns Inline Review off **everywhere at once**: the editor (no colors, buttons, bars, sidebar data) and Claude (no band, no auto-review, no recording). Flip it from either side:

- **In Claude:** `/inline-review off`, and `/inline-review on` to bring it back.
- **In Cursor / VS Code:** the ⏻ button at the top of the Inline Review sidebar, the command **Inline Review: Turn off everywhere**, or **⌥⌘⇧O** (Ctrl+Alt+Shift+O) to toggle. While it's off, the status bar shows `⏻ Inline Review off`; click it to turn it back on.

It's a file, `~/.claude/inline-review/off`, so both sides see the same switch. Turning it off never touches git or your files.

Finer-grained: **Stop review here** (one repo), the `inlineReview.enabled` setting (editor only).
