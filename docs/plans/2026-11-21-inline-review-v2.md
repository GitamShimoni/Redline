# Inline Review v2 Implementation Plan

> **Historical record.** The v2 implementation plan, written when the project was called Inline Review. Kept for its reasoning; the code has moved on. For how Redline works today, see `README.md` and `CLAUDE.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Inline Review into a cockpit for parallel Claude sessions: colors per worktree, auto-activation, Review window, why records, a gate, Ask/Fix threads, Open PR, a sidebar (Sessions / PRs / Worktrees), and usage numbers.

**Architecture:** Pure helpers shared by the mod and the extension live in `claude-plugin/hooks/lib/*.js` (plain ESM JS, unit-tested, imported by the TS extension through esbuild). The mod (`register.js`) records, gates and delivers. The extension reads and writes the shared files and draws everything. Communication goes only through files in `~/.claude/inline-review/` and `<worktree git dir>/inline-review/`.

**Tech Stack:** as v1 (TypeScript, esbuild, jsdiff, vitest), plus the `gh` and `claude` CLIs at runtime.

**Spec:** `docs/specs/2026-11-21-inline-review-v2-design.md`

## Global Constraints

- Shared file names: user dir `~/.claude/inline-review/` → `registry.json`, `sessions/<id>.json`, `usage/<id>.json`, `Review.code-workspace`, `snapshot.mjs`, `statusline-previous.json`. Worktree dir `<git-path inline-review>/` → `active`, `why.jsonl`, `inbox.jsonl`, `outbox.jsonl`, `threads.json`, `stats.json`.
- Every JSON write is atomic (write a temp file, then rename). JSONL readers skip bad lines.
- Palette order: blue 🟦, green 🟩, orange 🟧, purple 🟪, red 🟥, yellow 🟨, brown 🟫, gray ⬜.
- Gate holds: commit, push, `gh pr create`, add, rm, mv, stash, reset, restore, `checkout -- <path>` / `checkout <rev> -- <path>`, `apply --cached`, update-index.
- Cleanup never uses `--force` or `-D`.
- Child processes get a PATH with `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.claude/local` added (GUI apps on macOS don't inherit the shell PATH).
- Copy: emoji buttons `✅ Accept` `❌ Reject` `💬 Ask` `⧉ Diff`, `⌄ N removed`.

## Review Focus

1. **A gate false negative** (`cd ../wt/x && git add -A && git commit`, `bash -lc "git commit …"`, `git -C path commit`): must hold. Pinned in Task 2's gate table.
2. **Two writers on `registry.json`** (mod + extension): an entry from one must survive the other's write. Pinned in Task 2 (`upsert keeps other entries`), and both re-read before writing.
3. **Cleanup on a dirty or unpushed worktree:** must skip it, never delete. Pinned in Task 7 (real git).
4. **A Fix sent twice** (two polls race): delivered once. Pinned in Task 2 (`undelivered skips delivered ids`).
5. **gh / claude missing or logged out:** the sidebar shows one hint row, and Ask says why; nothing throws. Pinned in Task 7 (`gh failure yields a hint row`) and Task 5 (`ask without claude explains`).

---

### Task 1: Shared library: colors, paths, jsonl, registry
- Create `claude-plugin/hooks/lib/{paths,colors,jsonl,registry}.js`; test `test/lib/core.test.ts`.
- Produces: `PALETTE: {name, emoji, rgb}[]`, `assignColor(path: string, used: string[]): string`, `paletteEntry(name)`; `parseJsonl(text): object[]`, `toJsonl(obj): string`; `parseRegistry(text): {worktrees: Entry[]}`, `upsertWorktree(reg, entry): reg`, `removeWorktree(reg, path): reg`; `USER_DIR(home)`, file-name constants.
- Tests: `assignColor is stable per path`, `assignColor moves off used hues and wraps when all are used`, `parseJsonl skips bad lines`, `upsert keeps other entries and keeps the existing color`, `remove drops only that path`.

### Task 2: Shared library: gate, why, inbox, usage, worktrees, PRs
- Create `claude-plugin/hooks/lib/{gate,why,inbox,usage,git-info}.js`; tests `test/lib/gate.test.ts`, `test/lib/rest.test.ts`.
- Produces: `heldCommand(cmd): string | null`, `commandTargetDir(cmd, cwd): string`, `gateMessage(n): string`; `lastAssistantText(msgs)`, `whyRecord(fields)`, `matchWhy(records, file, addedLines): record | null`; `undelivered(inbox, outbox)`, `messagePrompt(msg): string`, `notesContext(notes): string`; `snapshotFromStatus(status, now)`, `usageLevel(pct)`, `usageText(snap)`; `parseWorktreeList(porcelain)`, `worktreeStatus(info)`, `groupPrs(prs)`, `defaultBase(name)`.
- Tests: a table of 30+ commands for `heldCommand` (held: `git commit -m x`, `cd ../wt/a && git add -A && git commit`, `git -C /x push`, `bash -lc "git commit"`, `gh pr create --fill`, `git stash`, `git checkout -- a.ts`, `git restore --staged .`, `git update-index --add …`; not held: `git status`, `git diff`, `git log`, `git checkout -b new`, `git switch main`, `npm test`, `gh pr list`, `git worktree add ../wt/x`) and `commandTargetDir`; `matchWhy prefers the record containing the added lines`; `undelivered skips delivered ids`; `snapshotFromStatus reads context and rate limits, tolerates missing`; `parseWorktreeList reads prunable and detached`; `worktreeStatus precedence: missing > merged > closed > dirty > unpushed > PR open > no PR`; `groupPrs splits main/staging/other`; `defaultBase('be-kling4-staging') === 'staging'`.

### Task 3: Colors in the editor, emoji buttons, why hover
- Modify `src/ui/editorUi.ts`, `src/ui/store.ts`; create `src/ui/shared.ts` (registry/why IO for the extension: `readRegistry()`, `writeRegistry(fn)`, `readWhy(gitDir)`, `worktreeGitDir(root)`).
- Decorator: 8 decoration sets, picked by the review's worktree color. Lenses: `🟦 name` label, then the emoji buttons. Hover on any changed line: why + buttons + removed block (pure `hoverMarkdown(h, uri, why?, label)` in `plan.ts`; test `hover shows the request and Claude's reasoning`).

### Task 4: Mod v2 (auto-activation, why recorder, gate, heartbeats, inbox, band)
- Rewrite `claude-plugin/hooks/register.js` on top of the lib. Behaviour per spec §4.1, §4.3, §4.4, §4.5 (delivery), §4.6, §4.10. Commands: `/inline-review [open|editor code|editor cursor|gate on|gate off]`.

### Task 5: Threads (Ask / Fix), reject notes, stats
- Create `src/ui/threads.ts`, `src/review/ask.ts` (`buildAskPrompt(...)`, pure, tested; `runClaude(args, cwd)`), `src/review/files.ts` (`appendInbox`, `readOutbox`, `bumpStat`).
- Tests: `ask prompt holds file, lines, diff, why and question`; `ask without claude explains` (spawn failure → message).

### Task 6: Review window and Open PR
- Create `src/ui/reviewWindow.ts` (`workspaceJson(entries)`, pure, tested; open/sync), and an Open PR command (base quick pick, inbox `pr` or a manual commit/push/`gh pr create`).

### Task 7: Sidebar (Sessions, Pull requests, Worktrees + Clean up) and usage
- Create `src/git/gh.ts` (`ghJson(args, cwd)`), `src/git/worktrees.ts` (`listWorktrees(repo)`, `cleanup(plan)`), `src/ui/sidebar.ts`, `src/ui/usage.ts`; contribute `viewsContainers` / `views`.
- Tests (real git): `cleanup removes a merged clean worktree, skips dirty and unpushed, prunes missing`; `gh failure yields a hint row` (pure tree builder).
- Usage: the status-line script `claude-plugin/statusline/snapshot.mjs` (bundled to `dist/snapshot.mjs`); the "Set up usage tracking" command.

### Task 8: Ship
- README and CLAUDE.md updates, version 0.4.0, `npm run check`, package, sync to the device.
