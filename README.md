# Inline Review

Review an AI agent's changes **inline in VS Code or Cursor**, the way Cursor's agent works: every change is highlighted in your normal editor with **✓ Accept · ✗ Reject** above it. What you accept is staged in git, and what you reject goes back to the staged version.

It works from git alone, so it doesn't matter who changed the file: Claude Code, another agent, a formatter, or you.

## How it works

- **Accepted** = staged (the git index). **Pending** = anything not staged yet.
- **Accept** stages that one change. Your file isn't touched.
- **Reject** puts the staged lines back, through the editor, so **Cmd+Z undoes it**.
- Commit whatever is staged, however you like.

## Use it

1. Open your repo in VS Code or Cursor and run **Inline Review: Start review here** (or click `◇ Review off` in the status bar). This stages what you have now as the starting point and turns review on for this repo.
2. Let Claude work.
3. Changed files show:
   - added lines in green, with the changed words brighter;
   - a one-line edit with its old version faded at the end: `⟵ was: …`;
   - a dashed red line where code was removed. Hover it to see the removed code; click **⌄ N removed** to see it as real red rows, or **Diff** for the full diff.
4. Accept or reject each change: **hover** any changed line (or a pill) and click **Accept** / **Reject** in the card, **Cmd+click** the floating **✓ Accept │ ✕ Reject** pills at the end of the change (VS Code only runs inlay-hint pills on Cmd+click), or press ⌥⌘Y / ⌥⌘N. For a whole file, use the review bar at the bottom right (`↑ ↓ Change 2 of 5  ✕ Reject file  ✓ Accept file`); for everything, click `◆ N files to review`.

| | Mac | Windows / Linux |
|---|---|---|
| Accept change at cursor | ⌥⌘Y | Ctrl+Alt+Y |
| Reject change at cursor | ⌥⌘N | Ctrl+Alt+N |
| Next / previous change (across files) | ⌥] / ⌥[ | Alt+] / Alt+[ |
| Next / previous file | ⌥⇧] / ⌥⇧[ | Alt+Shift+] / Alt+Shift+[ |
| List of changes | ⌥⌘R | Ctrl+Alt+R |

You never need to go back to Claude to move around: when you finish a file (its last change accepted or rejected), the next file to review opens by itself (`inlineReview.autoAdvance`), and the review bar's `‹ File 2 of 3 ›` moves between files.

Review after Claude's turn ends. If you reject while Claude is still editing, it may redo the change.

## Install

```bash
npm ci && npm run package
code --install-extension inline-review-0.2.1.vsix      # VS Code
```

In Cursor: Extensions view → `⋯` → **Install from VSIX…** → pick the `.vsix`.

### "Review waiting" in Claude Code / Claude Desktop

The `claude-plugin/` folder is a small Claude Code mod. When a repo with review on has pending changes, it shows `◇ 3 files to review in your editor · +12 −4  [Open in editor]` above the prompt, and a toast when Claude's turn ends.

```bash
claude plugin marketplace add /path/to/inline-review
claude plugin install inline-review@inline-review
```

Then run `/reload-plugins` in open sessions. `/inline-review` shows the count, `/inline-review open` opens the first change, and `/inline-review editor cursor` makes **Open** use Cursor (the default is `code`). It needs a Claude Code version that supports mods (2.1.287+), like Overwatch.

## Turn it off

- In one repo: **Inline Review: Stop review here**. Git isn't touched.
- Everywhere: set `inlineReview.enabled` to `false`.
- The Claude Code indicator: `claude plugin disable inline-review@inline-review`.

Settings: `inlineReview.buttons` (`floating` pills + review bar, `codelens`, or `off`), `inlineReview.ghostText`, `inlineReview.maxFileSizeKB` (1024).
