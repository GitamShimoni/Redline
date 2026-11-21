# Inline Review — design

Status: draft for approval · 2026-11-21 · owner: Gitam

A VS Code / Cursor extension that shows an AI agent's code changes **inline in the normal editor**, Cursor-agent style, and lets you **Accept** or **Reject** each change. Git's staging area is the only record of what you accepted.

Marks: **(decided)** = Gitam's decision in conversation. **(call)** = Claude's call, open to correction. Everything else is a direct consequence.

---

## 1. Intent

Gitam works with Claude Code (CLI / Desktop) and wants to review what it changed the way Cursor's agent lets you: see the change in the code itself, then keep or undo it, change by change. Overwatch (a Claude Code mod) does review in its own pane; this project brings review **into the editor** instead. **(decided)**

"Done" looks like: Claude edits five files; Gitam opens them in VS Code or Cursor and sees every change highlighted in place, with ✓ / ✗ above each one; accepting and rejecting is one click (or one key) each, never loses code, and leaves the staging area holding exactly what he accepted, ready to commit.

## 2. Goals, non-goals, anti-goals

**Goals**

- Every pending change is visible in the normal editor tab: added lines, changed words, and removed lines. **(decided: approach C)**
- Accept / Reject per change, per file, and for everything. **(decided)**
- One click from any change to a full, real red/green diff of that file. **(decided: approach C)**
- Accurate no matter *how* a file changed: agent edit tools, shell commands, formatters, codegen, your own typing.
- Works in VS Code and Cursor from one build. **(decided)**
- Looks good: theme-aware, calm, Cursor-like. Removed lines get a "clever, nice-looking" treatment. **(decided)**
- Easy to turn off. **(call)**

**Non-goals (v1)**

- No AI calls: no explanations, risk scores, or summaries (Overwatch does that).
- No commit UI. You commit what's staged with any git tool.
- No integration with any specific agent. It works from git state alone, so it works with Claude Code, Codex, or a human.
- No handling of clashes with Cursor's own agent diffs. **(decided: deal with it after v1)**
- No JetBrains, no non-git repos, no multi-root workspaces beyond "each folder is its own repo" (see §9).

**Anti-goals: a failure even if it "works"**

- **Losing code.** A reject that deletes text the user never saw, or an accept/reject that hits the wrong lines after the file moved underneath it.
- **Staging something not accepted.** Partial accept must never `git add` a whole file.
- **Slowing typing or scrolling.** Decorations must not lag the editor on a 5,000-line file.
- **Noise.** Lenses and highlights on files with nothing pending, or hints that nag.

## 3. The model: git is the source of truth

| Concept | Where it lives |
|---|---|
| Accepted code | the git **index** (staged content) |
| The current code | the **editor buffer** (or the file on disk if not open) |
| Pending change | a hunk of `diff(index, current)` |
| Accept a hunk | write a new index blob with that hunk applied; file untouched |
| Reject a hunk | replace that hunk in the buffer with the index's lines, then save |
| Accept all / file | stage the current content |
| Reject all / file | restore the index content |

Consequences:

- No extra state to keep in sync, nothing to persist, survives restarts, agent-agnostic.
- Anything that stages (terminal `git add`, VS Code's Source Control view, Overwatch's Approve) counts as accepted and disappears from the review automatically. (Overwatch 2.2.x stages on Approve by default: its "Approve stages the change in git" setting, ADR 0012. Accepting here does *not* update Overwatch's own pending list. That's acceptable for v1: use one or the other as the review surface.)
- **Turned on per repo (decided).** Pending means "everything unstaged", so the extension stays silent in a repo until the user runs **"Inline Review: Start review here"**. That command:
  1. stages the current state (`git add -A`) as the starting point, after a confirm that names how many files will be staged;
  2. marks the repo as active (stored in `workspaceState`, keyed by repo root);
  3. turns highlights, lenses and the status bar on for that repo.
  It stays active across restarts until **"Inline Review: Stop review here"**, which only turns display off and never touches git. **"Inline Review: Accept current state as baseline"** re-runs step 1 in an active repo. Staging only ever happens on an explicit user command; never automatically, since that would silently accept unreviewed changes.
- In an inactive repo, the status bar shows only a faint `◇ Review off` item (click → Start review here). **(call)**

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Draw on the normal editor: decorations, CodeLens, hovers | Feels like Cursor; removed lines can't be real rows (VS Code API limit) |
| B | Open VS Code's inline diff editor as a "review tab" | Removed lines exact; separate tab; little control over buttons |
| **C** | **A by default + a "Full diff" button opening B** | **Chosen (decided).** Everyday flow in the real editor, exact view one click away, little extra code |

API facts the design rests on (verified against VS Code docs/issues):

- Decorations (`before`/`after` `contentText`) are single-line: no multi-line inserted text. Hence the removed-lines design in §6.3.
- Hover `MarkdownString` can run commands via `command:` links when `isTrusted` is set (prefer `{ enabledCommands: [...] }`).
- VS Code's git quick diff compares the working tree to the **staged version**: the same baseline as ours, so its built-in peek (`editor.action.dirtydiff.next`) shows exactly our pending changes as real rows.

## 5. Architecture

TypeScript, bundled with esbuild, one runtime dependency: `diff` (jsdiff). **(call)** Functional core, imperative shell; dependencies point one way:

```
extension.ts            activate(): wires everything, registers commands, owns disposables
  ui/*                  decorations, CodeLens, hover, status bar, quick pick, full diff, peek
    review/store.ts     ReviewStore: per-file pending hunks, refresh scheduling, change events
      git/git.ts        GitService: repo discovery, read index, write index, untracked/deleted lists
      core/*            PURE: hunks, apply, word diff, ids, line-ending handling (no vscode import)
```

### 5.1 `core/` (pure, unit-tested, no `vscode` import)

- `computeHunks(indexText, currentText) → Hunk[]`: line diff via jsdiff `diffLines`, grouped into contiguous change blocks with zero context.
  `Hunk = { id, oldStart, oldLines[], newStart, newLines[], kind: 'add' | 'delete' | 'modify' }`
- `hunkId(h)`: hash of `oldLines + newLines + the unchanged line just above and just below` (an anchor), **not line numbers**, plus an ordinal when identical hunks repeat. Accepting one hunk shifts the line numbers of the hunks below it, but their ids stay the same, so fast accepts in a row keep working. **(call)**
- `applyHunkToBase(indexText, hunk) → string`: the index text with this one hunk accepted. Used by Accept.
- `revertHunkRange(hunk) → { range, text }`: the replacement that puts the index lines back. Used by Reject.
- `wordDiff(oldLine, newLine)`: changed character ranges, for one-to-one modified lines (jsdiff `diffWordsWithSpace`).
- Line endings: split on `\r?\n`; keep the document's EOL when writing back; keep the presence or absence of a final newline.

### 5.2 `git/GitService`

- Repo discovery and change events come from the built-in `vscode.git` extension API (`getAPI(1)`): `repositories`, `repository.state.onDidChange` (fires when the index changes, including from a terminal or Overwatch). It also gives the git binary path. **(call)**
- Operations run the git CLI via `execFile` (no shell), with `cwd` set to the repo root:
  - Read index content: `git ls-files -s -- <path>` (mode + blob sha), then `git cat-file blob <sha>`. Cache by sha.
  - Write index content (Accept): `git hash-object -w --stdin` (content on stdin), then `git update-index --add --cacheinfo <mode>,<sha>,<path>`. Same technique as Overwatch (its ADR 0005). Never `git add` for a partial accept.
  - Untracked (new) files: `git ls-files --others --exclude-standard`.
  - Deleted files: `git ls-files --deleted`.
  - Changed files list (for counts): `git diff --name-only` (index vs worktree) + untracked.
- One operation queue per repo: index writes are serialized so two quick accepts can't race on `.git/index.lock`. Each queued action re-reads the index and **re-resolves its hunk id when it runs**, not when it's clicked. Retry once on `index.lock` contention.
- Git filters and line-ending settings: read with `git cat-file --filters --path=<path> <sha>` and write with `git hash-object -w --stdin --path=<path>`, so `core.autocrlf`, `.gitattributes` eol and clean/smudge filters are respected. Git LFS pointer files are treated as binary (file-level only). **(call)**

### 5.3 `review/ReviewStore`

- Holds `Map<fileUri, FileReview>`; `FileReview = { indexText | null, hunks, status: 'modified' | 'added' | 'deleted' | 'binary' | 'tooLarge' }`.
- Recomputes a file's hunks when its document changes (debounced ~150 ms), when the repo state changes (index moved), or when the file changes on disk (`FileSystemWatcher`).
- Computes hunks in full only for **open** documents. For files not open, it keeps only the list and counts (from `git diff --numstat`), so a 300-file change stays cheap.
- Emits `onDidChange(fileUri | 'all')`; all UI subscribes.

### 5.4 `ui/`

`decorations.ts`, `codelens.ts`, `hover.ts`, `statusBar.ts`, `navigator.ts` (quick pick + next/prev), `fullDiff.ts` (content provider + `vscode.diff`), `peek.ts`, `commands.ts`. Views read from the store and call commands. They never touch git directly.

## 6. UI

### 6.1 The look in the editor

```
      ✓ Accept  ✗ Reject  ⌄ 3 removed  ⧉ Diff          ← CodeLens above each change
  41 │   const user = await getUser(id)
  42 ▌   if (!user) return null              ⟵ was: if (!user) throw new NotFound()
  43 ▌   const plan = user.plan ?? 'free'                                 ← green line
     ┊ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─   ← red seam: lines were removed here
  44 │   return plan
```

- **Added lines:** soft green whole-line background, green gutter bar, green mark in the scrollbar.
- **One-line edits** (one old line ↔ one new line): only the changed words get the stronger green, and the old line shows after it as faded, struck-through ghost text: `⟵ was: …`, truncated around 80 characters. This is the most common edit, and it reads as before/after on one line with no clicks. **(call)**
- **Removed lines (the "clever" part), three layers:**
  1. *The seam:* a thin dashed red line at the exact spot the code was removed (a top border on the next line), plus a red mark in the gutter and the scrollbar. You always see *that* something was removed, and where.
  2. *The hover card:* hovering the seam or the lens shows the removed code syntax-highlighted as a `diff` block (red `−` lines), with **Accept · Reject · Show inline · Full diff** links. You see *what* was removed without leaving the code.
  3. *Show inline* (`⌄ 3 removed` on the lens): opens VS Code's own quick-diff peek at that change. The removed lines appear as **real red rows** inside the editor, and Esc closes it. This uses the built-in `editor.action.dirtydiff.next` with the cursor placed just above the hunk. Its baseline is the index, the same as ours.
- **Buttons (revised 2026-11-21, after first use):** by default, clickable *floating pills* at the end of each change's last line: `✓ Accept ⌥⌘Y │ ✕ Reject ⌥⌘N │ ⌄ N removed`. These are inlay hints, the only clickable element an extension can put inside the code; VS Code has no API for true floating overlays, and it runs inlay-hint commands only on **Cmd+click**. So plain-click buttons live in the hover card, shown when hovering any changed line or a pill (links first, then the removed code). A *review bar* in the status bar (right side) shows `↑ ↓ Change 2 of 5  ✕ Reject file  ✓ Accept file` while the file has changes. The CodeLens row below is the `codelens` option.
- **Lenses** (option) appear only on changes, never on clean files. Labels are short: `✓ Accept` `✗ Reject` `⌄ N removed` (only when lines were removed) `⧉ Diff`.
- **Colors** are contributed theme colors (`inlineReview.addedLineBackground`, `…addedWordBackground`, `…removedSeam`, `…ghostText`) defaulting to the theme's `diffEditor.*` colors, so they fit any theme in VS Code or Cursor.

### 6.2 File and workspace level

- **Status bar** (left): `◆ 7 changes · 3 files`. Hidden when nothing is pending. Clicking it opens the **review list**.
- **Review list** (quick pick): one row per file, e.g. `src/api.ts  +12 −3  (2 changes)`. New files are marked `new` and deleted files `deleted`. Each row has inline buttons ✓ (accept file) ✗ (reject file) ⧉ (diff). Choosing a row opens the file at its first change. The top rows are **Accept all** and **Reject all** (asks to confirm).
- **Editor title bar** (only when the file has pending changes): `✓ Accept file`, `✗ Reject file`, `⧉ Full diff`, `↓ Next change`.
- **Next / previous change** walks through every pending change across files, in path order. **Next / previous file** (`⌥⇧]` / `⌥⇧[`, and `‹ File 2 of 3 ›` in the review bar) jumps between files. **Auto-advance** (revised 2026-11-21): after an accept or reject the cursor moves to the next change; when a file has nothing left, the next file to review opens at its first change (`inlineReview.autoAdvance`, default on). The whole review happens in the editor without going back to Claude.

### 6.3 New and deleted files

- **New file** (untracked): the whole file is one green "added" change. Accept = add it to the index. Reject = delete the file via `WorkspaceEdit.deleteFile`, which is undoable, after a modal confirm ("Delete new file X?"), since this is the only reject that removes a whole file. **(call)**
- **Deleted file:** it can't be decorated, so it shows only in the review list and the status count. Accept = `git rm --cached`. Reject = recreate it from the index content.
- **Binary or over 1 MB:** listed with file-level Accept / Reject only, no inline view. **(call)**

### 6.4 Keyboard **(call; the builder checks for conflicts in VS Code and Cursor)**

| Action | Mac | Win/Linux |
|---|---|---|
| Accept change at cursor | `⌥⌘Y` | `Ctrl+Alt+Y` |
| Reject change at cursor | `⌥⌘N` | `Ctrl+Alt+N` |
| Next / previous change | `⌥]` / `⌥[` | `Alt+]` / `Alt+[` |
| Open review list | `⌥⌘R` | `Ctrl+Alt+R` |

All keys are active only when `inlineReview.hasPending` is set (a context key).

### 6.5 Turning it on and off

- Per repo: **Start review here** / **Stop review here** (see §3). Inactive repos get no git calls beyond discovery.
- Global kill switch: the `inlineReview.enabled` setting (default on). When off, nothing is drawn in any repo and no git calls run.
- Fine-grained settings: `inlineReview.ghostText` (on), `inlineReview.buttons` (`floating` | `codelens` | `off`, default `floating`; see §6.1), `inlineReview.maxFileSizeKB` (1024).

### 6.6 Indicator in Claude Code / Claude Desktop **(decided: added 2026-11-21)**

A small companion **Claude Code mod** (plugin with a hooks module, the same mechanism as Overwatch) lives in the same repo under `claude-plugin/`. It only *indicates*; all reviewing happens in the editor.

- **Above the prompt** (CLI and Desktop), when the session's repo is active and has pending changes: `◇ 7 to review · 3 files   [Open in editor]`. Hidden when nothing is pending or the repo isn't active.
- **When a turn ends** with pending changes: a toast, `7 changes to review in your editor`.
- **Open in editor** opens the first pending file at its first change: through Claude Code's editor bridge (`ide` / `openFile`) when connected, otherwise the editor CLI (`cursor` or `code`, a setting, default `code`) with `-r -g file:line`. Same approach as Overwatch.
- **`/inline-review`** prints the count; `/inline-review open` does the same as the button.
- **Shared state:** the extension marks a repo active by writing `$(git rev-parse --git-path inline-review/active)` (inside `.git`, so never committed and correct for worktrees) on **Start review here**, and deleting it on **Stop**. The mod shows nothing unless that file exists. Counts come straight from git (`git diff --numstat`, `git ls-files --others --exclude-standard`), so the mod and the extension always agree without talking to each other.
- **Mod rules (from Overwatch's experience):** every `$` use lives in top-level functions of `hooks/register.js`; never `await $.ui.open`; one failing git call must never block Claude's turn (catch and go on); the drawing uses only documented props.
- **Install:** the repo root holds `.claude-plugin/marketplace.json` listing `./claude-plugin`, so `claude plugin marketplace add <repo>` then `claude plugin install inline-review@inline-review`. Requires the same mod-capable Claude Code as Overwatch (2.1.287+).
- If Overwatch is also installed, both bands show. That's fine for v1.

## 7. Correctness rules

1. **Stale-click guard:** every Accept or Reject carries the hunk id the user saw. At execution, the extension re-reads the index and buffer and recomputes. If that id no longer exists, it does nothing, refreshes, and shows the status line "Change moved, try again". No fuzzy matching.
2. **Accept never writes the file.** It only writes the index, built from the *current index text* plus that one hunk, so other unaccepted hunks stay out.
3. **Reject edits through the editor** (`WorkspaceEdit`), so Cmd+Z undoes it. It saves the document afterwards only if it had no unsaved edits before the reject. Otherwise the reject stays as an unsaved edit like any other. **(call)**
4. **Unsaved buffers:** hunks are computed against the buffer, so you see your own typing too. Accept stages the hunk's buffer content even when it's unsaved. That's acceptable, because the staged content is exactly what you saw. **(call)**
5. **Preserve file mode** from `ls-files -s`. New files get `100755` if executable on disk, otherwise `100644`.
6. **Encoding:** UTF-8 only for inline review. A file that doesn't decode cleanly is treated as binary (file-level only).
7. **Merge conflicts** (unmerged index entries): the extension skips the file and labels it `conflict` in the list. It never writes the index for it.
8. **Reviewing while the agent works:** v1 is designed for reviewing after the agent's turn. Reject during a turn is allowed (Claude Code re-reads a file that changed before editing it again), but the agent may redo the change. The README says to review after the turn ends. No queueing in v1. **(call)**
9. **No git repo / git missing:** the extension stays fully inactive, without errors. If the workspace has no repo, it logs one line to its output channel.

## 8. Quality bar

- **Unit tests** (vitest) for all of `core/`: hunk grouping, apply/revert round-trips (accepting every hunk equals staging the whole file; rejecting every hunk equals the index text), CRLF, missing final newline, empty files, seeded property tests on random edits.
- **Integration tests** (`@vscode/test-electron`) on throwaway git repos: accept and reject a middle hunk with others around it, the stale-click guard, a new file, a deleted file, a mode-preserving accept, and a concurrent double-accept.
- **Performance check:** a 5,000-line file with 50 hunks decorates in under 50 ms after a change, and typing stays smooth.
- **Delivery:** `vsce package` produces a `.vsix`. Install it in VS Code with `code --install-extension` and in Cursor with "Install from VSIX…". No marketplace publish in v1. **(call)**
- **Lint and format:** ESLint (strict TS) and Prettier. `npm run check` runs everything.

## 9. Left to the builder

- Exact debounce values, cache sizes, and the internal shape of the hunk-to-decoration mapping.
- Whether the hover is attached to the seam line, the lens line, or both, whichever feels better in practice.
- `engines.vscode`: start at `^1.90.0`. In milestone 1, check Gitam's Cursor (About → VS Code version) and lower it if needed. **(call)**
- Fallback if `editor.action.dirtydiff.next` is missing or behaves differently in Cursor: hide "Show inline" and keep the hover.
- Multi-root workspaces: support each folder's repo independently if it's cheap; otherwise the first repo only, documented.
- Icons (codicons), wording polish, and the extension's publisher id.

## 10. Milestones

1. **Skeleton:** extension activates, finds the repo, has an output channel, Start/Stop review per repo, the kill switch, and `npm run check`.
2. **Core:** `core/` with tests.
3. **Read-only view:** decorations, ghost text, removed seam, status bar count.
4. **Act:** CodeLens and commands for Accept and Reject per change, with the stale guard and integration tests.
5. **Scale up:** per-file and all-files actions, review list, next/prev, editor title buttons, keybindings.
6. **Removed lines, full depth:** hover card, Show inline (peek), Full diff.
7. **Edge files:** new, deleted, binary, conflict.
8. **Claude Code indicator:** the companion mod (§6.6), with the active-marker file written by the extension.
9. **Ship:** `.vsix` package, README with install steps for VS Code and Cursor, try it on a real Claude Code session.
