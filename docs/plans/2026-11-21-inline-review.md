# Inline Review Implementation Plan

> **Historical record.** The v1 implementation plan, written when the project was called Inline Review. Kept for its reasoning; the code has moved on. For how Redline works today, see `README.md` and `CLAUDE.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A VS Code/Cursor extension that shows unstaged (pending) changes inline with Accept/Reject per change, using the git index as "accepted", plus a Claude Code mod that shows "N to review" above the prompt.

**Architecture:** Functional core (`src/core`, pure, no `vscode`), a git layer (`src/git`, Node only, real git CLI), review actions written against small interfaces (`src/review`, testable without VS Code), and thin VS Code UI (`src/ui`, `src/extension.ts`). The companion mod lives in `claude-plugin/` and talks to the extension only through git state and a marker file.

**Tech Stack:** TypeScript 5, esbuild, jsdiff (`diff`), vitest, ESLint + Prettier, `@vscode/vsce`. Mod: plain JS ESM, Claude Code mods API.

**Spec:** `docs/specs/2026-11-21-inline-review-design.md`

## Global Constraints

- `engines.vscode`: `^1.90.0`. One runtime dependency: `diff`.
- Extension id `inline-review`, display name "Inline Review", settings/commands/colors prefix `inlineReview`.
- Accept never writes the working file; partial accept never runs `git add`; index writes go through `hash-object -w --stdin --path` + `update-index --add --cacheinfo`.
- Reject goes through `WorkspaceEdit` (undoable). Save afterwards only if the document wasn't dirty before.
- Hunk ids do not contain line numbers (content + anchors + ordinal).
- Read index content with filters: `git cat-file --filters --path=<rel> <sha>`.
- A repo is active iff the file at `git rev-parse --git-path inline-review/active` exists. Staging (`git add -A`) only on the explicit Start / Accept-baseline commands.
- Inline view only for UTF-8 text files ≤ `inlineReview.maxFileSizeKB` (1024) that aren't LFS pointers; others get file-level actions.
- Keys: accept `alt+cmd+y` / `ctrl+alt+y`, reject `alt+cmd+n` / `ctrl+alt+n`, next `alt+]`, prev `alt+[`, list `alt+cmd+r` / `ctrl+alt+r`, all `when: inlineReview.hasPending`.
- Mod: every `$` use is in a top-level function of `claude-plugin/hooks/register.js`; never `await $.ui.open`; hook failures never block the turn.

## Review Focus

1. **The file changes between showing a lens and clicking it** (the agent writes again, the user types): the click must act on the change the user saw or do nothing. Pinned in Task 4 (`stale id is a no-op`).
2. **CRLF files and files without a final newline:** accept/reject must keep both byte-exact. Pinned in Tasks 2 and 4.
3. **Several accepts in a row** without waiting: each must land, with no "moved" error. Pinned in Task 4 (`accepting hunks in sequence by id`).
4. **Identical changes repeated in one file** (the same line changed at 3 call sites): each is its own change. Pinned in Task 2 (`duplicate hunks get distinct ids`).
5. **A repo that isn't active, or a folder that isn't a repo:** zero decorations, no errors, no staging. Pinned in Task 5 (`inactive repo yields no reviews`).

---

### Task 1: Scaffold and manifest

**Files:**
- Create: `package.json`, `tsconfig.json`, `esbuild.mjs`, `eslint.config.mjs`, `.prettierrc.json`, `.vscodeignore`, `.gitignore`, `vitest.config.ts`, `src/extension.ts`, `CLAUDE.md`, `README.md`, `.claude-plugin/marketplace.json`
- Test: `test/smoke.test.ts`

**Interfaces:**
- Produces: `activate(ctx)` / `deactivate()` in `src/extension.ts`; the manifest contributions every later task fills in.

- [ ] **Step 1:** `package.json` with scripts `build` (esbuild → `dist/extension.js`, cjs, external `vscode`), `watch`, `typecheck` (`tsc --noEmit`), `lint`, `format:check`, `test` (`vitest run`), `check` (lint + format:check + typecheck + test), `package` (`vsce package --no-dependencies`). Contribute: configuration `inlineReview.enabled` (true), `.ghostText` (true), `.codeLens` (true), `.maxFileSizeKB` (1024); commands `inlineReview.start`, `.stop`, `.acceptBaseline`, `.acceptHunk`, `.rejectHunk`, `.acceptFile`, `.rejectFile`, `.acceptAll`, `.rejectAll`, `.next`, `.prev`, `.list`, `.fullDiff`, `.showInline`; colors `inlineReview.addedLineBackground` (default `diffEditor.insertedLineBackground`), `.addedWordBackground` (`diffEditor.insertedTextBackground`), `.removedSeam` (`editorGutter.deletedBackground`), `.ghostText` (`editorCodeLens.foreground`); the Global Constraints keybindings; `editor/title` menu items for acceptFile/rejectFile/fullDiff/next when `inlineReview.fileHasPending`.
- [ ] **Step 2:** smoke test `manifest declares every command it registers` reads `package.json` and asserts the 14 command ids above exist.
- [ ] **Step 3:** `activate` creates the output channel "Inline Review" and registers nothing else yet. Run `npm run check`. Expected: all green.
- [ ] **Step 4:** `CLAUDE.md`: architecture, layer rules (`core` and `git` never import `vscode`), commands, and the Global Constraints. `.claude-plugin/marketplace.json` lists `{ name: "inline-review", source: "./claude-plugin" }` under marketplace `inline-review`.
- [ ] **Step 5:** Commit `chore: scaffold extension`.

### Task 2: Core — lines, hunks, ids, apply, words

**Files:**
- Create: `src/core/text.ts`, `src/core/hunks.ts`, `src/core/words.ts`
- Test: `test/core/hunks.test.ts`, `test/core/words.test.ts`

**Interfaces:**
- Produces:
  - `type Text = { lines: string[]; eol: '\n' | '\r\n'; finalNewline: boolean }`
  - `parseText(s: string): Text` · `joinText(t: Text): string` (round-trip exact)
  - `type Hunk = { id: string; kind: 'add'|'delete'|'modify'; oldStart: number; oldLines: string[]; newStart: number; newLines: string[] }` (0-based starts; `oldStart` = index line where removal/insertion happens)
  - `computeHunks(base: string, current: string): Hunk[]`
  - `applyHunkToBase(base: string, hunk: Hunk, current: string): string` — base with this hunk accepted, base's eol and final-newline kept
  - `revertEdit(hunk: Hunk): { startLine: number; endLineExclusive: number; lines: string[] }` — the replacement in the current text
  - `wordDiff(oldLine: string, newLine: string): Array<{ start: number; end: number }>` — changed ranges in `newLine`

- [ ] **Step 1: Tests**
  - `parse/join round-trips` for `'a\nb'`, `'a\r\nb\r\n'`, `''`, `'\n'`.
  - `computeHunks` on base `a b c d` → current `a B c e d` gives 2 hunks: modify (`b`→`B`, oldStart 1) and add (`e`, oldStart 3).
  - `delete at end` and `add at start` kinds and starts.
  - `ids ignore line numbers`: the same edit with 5 lines inserted above has the same id.
  - `duplicate hunks get distinct ids`: three identical `x`→`y` edits give 3 distinct ids.
  - `accept all = current`: folding `applyHunkToBase` over every hunk (recomputing between steps) yields `current`. Seeded property test with 200 random edit scripts, including CRLF and no-final-newline cases.
  - `reject all = base`: applying every `revertEdit` bottom-up to current yields base. Same property set.
  - `wordDiff('return 1', 'return 2')` → `[{start:7,end:8}]`.
- [ ] **Step 2:** Run `npx vitest run test/core`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement. Hunks come from jsdiff `diffArrays(baseLines, curLines)`, grouping adjacent removed/added runs. id = sha1 of `prevUnchangedLine \0 oldLines \0 newLines \0 nextUnchangedLine` + `#n` ordinal for repeats (Node `crypto`). Comparisons happen on lines without eol.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(core): hunks, apply, revert, word diff`.

### Task 3: Git layer

**Files:**
- Create: `src/git/git.ts`
- Test: `test/git/git.test.ts` (real git in `fs.mkdtemp` repos)

**Interfaces:**
- Produces `class Git { constructor(root: string, gitPath = 'git') }` with:
  - `static findRoot(dir: string, gitPath?): Promise<string | null>`
  - `readIndex(rel): Promise<{ mode: string; sha: string; text: string; binary: boolean; lfs: boolean } | null>` (null = not in index; `binary` = contains NUL or isn't valid UTF-8; `lfs` = starts with `version https://git-lfs`)
  - `writeIndex(rel, text, mode?: string): Promise<void>` (mode defaults: existing entry's, else `100755` if executable on disk, else `100644`)
  - `removeFromIndex(rel)` · `addAll()` · `restoreFromIndex(rel)` (`git checkout-index -f -- rel`)
  - `pending(): Promise<Array<{ rel: string; status: 'modified'|'added'|'deleted'|'conflict'; added: number; removed: number }>>` from `diff --numstat -z`, `ls-files --others --exclude-standard -z`, `ls-files --deleted -z`, `ls-files -u -z`
  - `markerPath(): Promise<string>` (absolute `--git-path inline-review/active`) · `isActive()` · `setActive(on: boolean)`
  - all writes run through a per-instance promise queue; one retry after 100 ms on `index.lock`.
- [ ] **Step 1: Tests:** `readIndex returns staged text, not disk`; `writeIndex stages exact bytes and keeps mode 100755`; `writeIndex respects autocrlf` (with `core.autocrlf=true`, a CRLF text writes an LF blob); `pending lists modified, added, deleted, conflict`; `two concurrent writeIndex calls both land`; `setActive creates and removes the marker inside .git`; `findRoot returns null outside a repo`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement with `execFile` (no shell) and `maxBuffer` 64 MB. Stdin goes to `hash-object` via `child.stdin.end(buf)`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(git): index read/write, pending list, active marker`.

### Task 4: Review actions (VS Code-free)

**Files:**
- Create: `src/review/actions.ts`, `src/review/types.ts`
- Test: `test/review/actions.test.ts` (real git + a fake document)

**Interfaces:**
- Consumes: Task 2, Task 3.
- Produces:
  - `interface Doc { text(): string; replaceLines(start: number, endExclusive: number, lines: string[]): Promise<void>; isDirty(): boolean; save(): Promise<void> }`
  - `type Outcome = { ok: true } | { ok: false; reason: 'moved' | 'binary' | 'conflict' | 'error'; message: string }`
  - `acceptHunk(git, rel, doc, id): Promise<Outcome>` — re-read index, recompute, find id, `writeIndex(applyHunkToBase(...))`
  - `rejectHunk(git, rel, doc, id): Promise<Outcome>` — recompute, find id, `replaceLines(revertEdit)`, save if it wasn't dirty before
  - `acceptFile(git, rel, current: string | null)` (null = deleted → `removeFromIndex`) · `rejectFile(git, rel, doc | null)` (null doc + deleted → `restoreFromIndex`; added → caller deletes the file)
- [ ] **Step 1: Tests:** `accept middle hunk stages only it`; `reject middle hunk leaves others and saves a clean doc`; `reject keeps unsaved state for a dirty doc` (no save call); `stale id is a no-op` (returns `moved`, index and doc unchanged); `accepting hunks in sequence by id` (3 ids collected up front, all accepted in order → index equals current); `CRLF file accept and reject are byte-exact`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Each action is enqueued on the git queue and resolves the id inside the queue.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(review): accept/reject actions with stale guard`.

### Task 5: ReviewStore and activation

**Files:**
- Create: `src/review/store.ts`, `src/ui/statusBar.ts`
- Modify: `src/extension.ts`
- Test: `test/review/store.test.ts` (store logic behind an injected `Workspace` interface)

**Interfaces:**
- Produces: `class ReviewStore { repos: Map<string, Git>; isActive(root): boolean; fileReview(uri): FileReview | undefined; pendingFiles(): PendingFile[]; onDidChange: Event<void>; refresh(uri?): void; start(root); stop(root) }` with `FileReview = { rel; root; status; hunks: Hunk[]; indexText: string | null }`. Context keys `inlineReview.hasPending` and `inlineReview.fileHasPending`.
- [ ] **Step 1: Tests:** `inactive repo yields no reviews`; `start stages everything and activates` (after start, `pendingFiles()` is empty and the marker exists); `stop keeps git untouched`; `refresh after an external git add drops the file`.
- [ ] **Step 2–4:** Implement. Repo discovery uses the `vscode.git` API when present (`repositories`, `onDidOpenRepository`, `state.onDidChange`), falling back to `Git.findRoot` per workspace folder. Document changes are debounced 150 ms. Hunks are computed for open documents only. `inlineReview.enabled=false` disables everything (no git calls). Status bar `◆ N changes · M files` (active, N>0) opens the list; `◇ Review off` (inactive) runs start. `start` confirms with a modal naming the file count. Run tests: PASS.
- [ ] **Step 5:** Commit `feat: review store, activation per repo, status bar`.

### Task 6: Decorations

**Files:**
- Create: `src/ui/decorations.ts`
- Test: `test/ui/decorationPlan.test.ts`

**Interfaces:**
- Produces: pure `planDecorations(hunks: Hunk[], ghost: boolean): { added: LineRange[]; words: CharRange[]; ghosts: { line: number; text: string }[]; seams: number[] }`, plus `Decorator` (vscode) applying it to visible editors on store change.
- [ ] **Step 1: Tests:** a 1:1 modify gives a word range and a ghost `⟵ was: <old>` cut to 80 chars with `…`; a pure delete gives a seam at `newStart` (clamped to the last line); a multi-line modify gives added lines plus a seam and no ghost; `ghost=false` gives no ghosts.
- [ ] **Step 2–4:** Implement. Added = whole-line background + gutter + overview ruler (left lane). Seam = `isWholeLine`, `borderWidth: '1px 0 0 0'`, `borderStyle: 'dashed'`, `borderColor: ThemeColor('inlineReview.removedSeam')` + overview ruler. Ghost = `after` attachment, `ThemeColor('inlineReview.ghostText')`, italic, `textDecoration: 'line-through; opacity: 0.7'`. Run: PASS.
- [ ] **Step 5:** Commit `feat(ui): inline decorations`.

### Task 7: CodeLens, commands, navigation, review list

**Files:**
- Create: `src/ui/codelens.ts`, `src/ui/commands.ts`, `src/ui/navigator.ts`, `src/ui/vscodeDoc.ts` (the `Doc` implementation over `TextDocument` + `WorkspaceEdit`)
- Test: `test/ui/navigator.test.ts`

**Interfaces:**
- Produces: commands registered for all ids in Task 1. `acceptHunk`/`rejectHunk` take `(uri?: string, id?: string)`; with no args they use the hunk at the cursor. `nextTarget(files: PendingFile[], current: { rel; line } | null, dir: 1 | -1): { rel; line } | null`.
- [ ] **Step 1: Tests:** `nextTarget` walks hunks in path order, wraps around at the end, and skips deleted files' lines (going to the file instead).
- [ ] **Step 2–4:** Implement. Lens labels: `$(check) Accept`, `$(close) Reject`, `$(chevron-down) N removed` (only when `oldLines.length > 0` and not a 1:1 modify), `$(diff) Diff`. A `moved` outcome → `setStatusBarMessage('Change moved, try again', 3000)`. The list is a QuickPick: `Accept all` and `Reject all` (modal confirm) on top, then files with `+a −r (n changes)` and `new`/`deleted`/`conflict`, and item buttons ✓ ✗ ⧉. Reject on an added file: modal "Delete new file X?", then `WorkspaceEdit.deleteFile`. Run tests: PASS.
- [ ] **Step 5:** Commit `feat(ui): lenses, commands, navigation, review list`.

### Task 8: Removed lines in depth — hover, Show inline, Full diff

**Files:**
- Create: `src/ui/hover.ts`, `src/ui/fullDiff.ts`, `src/ui/peek.ts`
- Test: `test/ui/hoverMarkdown.test.ts`

**Interfaces:**
- Produces: pure `hoverMarkdown(hunk, languageId, uri): string` and an `inline-review-index:` `TextDocumentContentProvider` that serves the index text for `?rel=&root=`.
- [ ] **Step 1: Tests:** markdown contains a fenced `diff` block with `- ` lines for oldLines and `+ ` for newLines; links `command:inlineReview.acceptHunk?…`, `rejectHunk`, `showInline`, `fullDiff` with URI-encoded JSON args; at most 40 removed lines, then `… N more`.
- [ ] **Step 2–4:** Implement. The hover provider registers for `{ scheme: 'file' }`, answers only on seam lines and the first line of a hunk, and sets `isTrusted: { enabledCommands: [the four ids] }`. Full diff = `vscode.diff(indexUri, fileUri, 'name (staged ↔ pending)')`. Show inline = put the cursor on the line before `newStart` (or line 0), then `editor.action.dirtydiff.next`; if that command fails, show the hover instead (`editor.action.showHover`). Run tests: PASS.
- [ ] **Step 5:** Commit `feat(ui): hover card, show inline, full diff`.

### Task 9: Claude Code indicator mod

**Files:**
- Create: `claude-plugin/.claude-plugin/plugin.json`, `claude-plugin/hooks/hooks.json`, `claude-plugin/hooks/register.js`, `claude-plugin/hooks/summary.js`
- Test: `test/mod/summary.test.ts`

**Interfaces:**
- Produces: pure `summarize(numstat: string, untracked: string): { changes: number; files: number; first: string | null }` and `bandText(s): string` (`◇ 7 to review · 3 files`) in `summary.js`.
- [ ] **Step 1: Tests:** `summarize` counts files from `-z` numstat + untracked, counts changes as files with binary `-` stats counted once, and `first` is the first path alphabetically. `bandText` handles singular/plural.
- [ ] **Step 2–4:** Implement `register(on)`: `session.start` registers `/inline-review` (`argumentHint: '[open]'`); `turn.complete` (main agent only) refreshes and, if `changes>0`, `$.ui.toast(changes + ' changes to review in your editor')`; `ui.render` `AbovePrompt` draws `Box(row)` [`Text ◇`, `Text`, `Button 'Open in editor'`] when active and `changes>0`, otherwise `next(e)`. Open = `$.mcp.call('ide','openFile',{ filePath, preview:false, makeFrontmost:true })`, falling back to `$.process.run([cli,'-r','-g',path+':1'])` with `cli` from the store setting (default `code`). Everything is wrapped in try/catch → `next(e)`. Run tests: PASS. Run `claude plugin validate claude-plugin` locally.
- [ ] **Step 5:** Commit `feat(mod): review-awaits indicator for Claude Code`.

### Task 10: Ship

**Files:**
- Modify: `README.md`
- [ ] **Step 1:** README: what it is, Start review here, the keys, install the `.vsix` in VS Code (`code --install-extension inline-review-*.vsix`) and Cursor (Extensions → … → Install from VSIX), install the mod (`claude plugin marketplace add <repo>`, `claude plugin install inline-review@inline-review`, `/reload-plugins`), turning it off.
- [ ] **Step 2:** `npm run check && npm run build && npm run package`. Expected: a `.vsix` is produced.
- [ ] **Step 3:** Manual check on a real Claude Code session: Start, let Claude edit 3 files, then accept one, reject one, use full diff, check the band shows and clears.
- [ ] **Step 4:** Commit `docs: README and packaging`.
