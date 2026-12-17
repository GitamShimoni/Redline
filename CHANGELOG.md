# Changelog

## Unreleased

- The store name is now **Redline: Review Claude Code Changes**, so people searching for Claude Code find it. The id stays `gitam.redline-inline-review`.
- After 25 reviews, Controls shows one quiet line to rate Redline (or report a problem). Any answer hides it for good. No popups.
- A clearer store page: what Redline does in one line, how it differs from Claude Code's own diff, links to both stores, and a note that Windows isn't supported yet.

## 1.0.25 (2026-12-02)

- New store name, **Redline Inline Review** (id `gitam.redline-inline-review`): "Redline" was already taken on the Marketplace. Commands, settings, the Claude plugin and your reviews don't change. If the old Redline is still installed, Redline offers to remove it.

## 1.0.23 (2026-12-02)

- The Claude plugin updates with the extension: when Redline updates and its plugin is newer than yours, it offers to update it, and Controls shows "Claude plugin: update".

## 1.0.22 (2026-12-02)

- Install from the VS Code Marketplace or Open VSX. Without a Redline clone on your computer, Controls installs the Claude plugin from GitHub, and the editor updates the extension.

## 1.0.21 (2026-11-30)

- Claude Desktop shows the band above the prompt.
- Session titles show what you typed, not Desktop's hidden notes.
- Real screenshots and a simpler README.

## 1.0.4 to 1.0.20 (2026-11-29)

- Cursor-style review: each change is a block in the file, with the removed lines in red and Accept / Reject on top.
- One-step setup (`npm run setup`) and `npm run ship`.
- Pause a review, and see reviews waiting in other worktrees.
- Remove a worktree from the Review panel.
- Deleted files open as their old text, with Accept / Reject.

## 1.0.0 (2026-11-25)

- New name: Redline.
- The band above Claude's prompt follows Claude: editing, files to review with Accept all and a one-line summary, all reviewed.
- Your own picture in the band.
- Controls panel: setup, updates, on / off, Claude usage.
- Baselines (a copy of each file before Claude's first edit), History with Undo, and New task in a new worktree.
- Review panel: repository, worktree, session, file, change.
- Rich mode: real inline blocks with buttons (VS Code's proposed `editorInsets` API).
- Ask and Fix threads, Why, Open PR, worktree colors.
