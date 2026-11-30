# Inline Review v2: a review cockpit for parallel Claude sessions

> **Historical record.** The v2 design, written when the project was called Inline Review. Some parts changed during implementation. For how Redline works today, see `README.md` and `CLAUDE.md`.

Status: draft for approval · 2026-11-21 · owner: Gitam · builds on `2026-11-21-inline-review-design.md` (v1)

Marks: **(decided)** = Gitam's decision in conversation. **(call)** = Claude's call, open to correction. Everything else follows from those.

---

## 1. Intent

Gitam runs about **3 Claude Code sessions at once**, spread across a frontend repo, a backend repo and sometimes a third. Claude creates worktrees, implements whole tasks and opens finished PRs. He only sees the result. With Cursor he watched every line land and could keep it, reject it, or redirect it. Now he feels he has "turned from an engineer to a vibe coder," less familiar with his own code and product.

v2 gives back line-level ownership without slowing the parallel sessions:

- **See every change in its file, in context**: inline, not in a side pane like Overwatch. **(decided)**
- **Understand why each line exists**: your request and Claude's reasoning, attached to the change.
- **Tell worktrees apart at a glance** by color. **(decided)**
- **Ask about, fix, accept or reject** each change inside the editor. **(decided)**
- **Open the PR and move on** to the next task once a worktree is accepted.
- **Stop checking `/usage` and `/context` by hand**: the numbers are always on screen.
- **See which worktrees are dead** (PR merged) and all open PRs, split by **→ main** and **→ staging**. **(decided)**

Success: across a day with 3 sessions, nothing reaches a PR that Gitam didn't accept line by line, and he can explain any line in it.

## 2. Goals, non-goals, anti-goals

**Goals (v2):** everything in §4, in the milestones of §8.

**Non-goals (v2):**
- Creating worktrees or starting Claude sessions from the editor. Claude creates them today and Gitam is happy with that. Revisit after the combat test.
- Merging PRs, reviewing teammates' PRs, or posting PR comments.
- Charts and history dashboards. "Stats" means simple counters (§4.9).
- JetBrains, Windows-specific work, GitLab/Bitbucket. GitHub through `gh` only.
- Fixing Cursor's own agent-review bar ("Keep all changes / Review Next File"). That is a known Cursor bug, not ours.

**Anti-goals:**
- **Blocking Claude's work.** Only git commands that would ship or stage are ever held (§4.4): commit, push, PR, and the index-changing ones. Edits, tests, reads and every other command always run.
- **Destructive cleanup without a clear confirm.** Never remove a worktree with uncommitted or unpushed work; never `--force`.
- **Staging Gitam's own work behind his back.** Auto-activation (§4.1) never runs `git add`.
- **A slow editor.** No blocking network calls on the UI path. GitHub is polled in the background with backoff.
- **A noisy editor.** Colors and buttons appear only on pending changes, as in v1.

## 3. Approaches considered

| Decision | Options | Chosen |
|---|---|---|
| When Claude waits | A: review any time, only commit/push/PR is held · B: Claude pauses after each plan step · C: review at the end only | **A (decided)**. Keeps 3 sessions moving and still guarantees nothing ships unreviewed. B leaves sessions idle; C is today's problem. |
| Where review happens | 1: one window per worktree, tinted · **2: one "Review" window gathering every active worktree** | **2 (decided)**. Tells worktrees apart in one place; costs a busier file tree and search. |
| Who does a Fix | **A: the live session that owns the worktree** · B: a forked copy, immediately | **A (decided)**. The owning session stays consistent with its later edits; the fix waits if it's busy. |
| Where the overview lives | **1: sidebar in the review window** · 2: a dashboard web view · 3: a pane in Claude Desktop | **1 (decided)**. Native, live, least code; 2 is twice the code; 3 splits attention again. |
| Button look | Bigger and colored | **Emoji labels `✅ Accept · ❌ Reject · 💬 Ask`** **(call)**. CodeLens color and size are shared by every extension. Size is VS Code's global `editor.codeLensFontSize`, documented in the README and never changed by us. |

## 4. How it works

### 4.1 Worktrees become "active" by themselves

- **Auto-activation (call):** when the Claude Code mod sees Claude's first `Edit` / `Write` / `MultiEdit` in a **linked worktree** (`git rev-parse --git-dir` ≠ `--git-common-dir`; worktrees usually live next to the main checkout), it writes that worktree's active marker: `$(git rev-parse --git-path inline-review/active)`, inside the worktree's own git dir as in v1. It **never stages anything**. A freshly created worktree starts clean, so everything pending is Claude's. A main checkout is never auto-activated, because it may hold Gitam's own uncommitted work; there he uses "Start review here" as in v1.
- "Start review here" from v1 stays, for repos Claude hasn't touched.
- **Registry:** every active worktree is listed in `~/.claude/inline-review/registry.json` (user-level, one file for all repos):
  `{ worktrees: [{ path, repoRoot, repoName, branch, color, sessionId?, addedAt, prUrl? }] }`.
  The mod adds entries; the extension adds them on Start review and removes them on cleanup or "Remove from review". Writes are atomic (write a temp file, then rename) and merge by `path`.

### 4.2 The Review window and worktree colors

- **Review window:** a multi-root workspace file at `~/.claude/inline-review/Review.code-workspace` whose folders are the registry's active worktrees. Command **"Inline Review: Open review window"**; the Claude band's **Open in editor** opens this file with `cursor` or `code` (the setting from v1). In that window, the extension keeps the folders in sync with the registry through `vscode.workspace.updateWorkspaceFolders`. Folder names are `■ <repoName>/<worktree name>`.
- **A worktree leaves the window** while nothing is pending after its PR is opened (it rejoins when something new is pending, §4.4), or when it's removed in cleanup. Leaving the window never touches its files.
- **Colors (call):** a palette of 8 hues, each paired with a colored emoji square so the color also shows in plain-text UI (CodeLens, tree items, status bar):
  `🟦 blue · 🟩 green · 🟧 orange · 🟪 purple · 🟥 red · 🟨 yellow · 🟫 brown · ⬜ gray`.
  A worktree's color = hash(worktree path) mod 8, then moved to the first free hue if another *active* worktree already uses it. It's stored in the registry, so it never changes while the worktree lives.
- **What the color paints:** the added-line background (the hue at low alpha), the gutter bar, the overview-ruler mark, the dashed removed-seam, and the emoji in the button row:
  `🟦 be-kling4   ✅ Accept   ❌ Reject   💬 Ask   ⧉ Diff`.
  One decoration type per hue (8 × the v1 types), created once. The ghost text (`⟵ was:`) keeps its neutral color.
- **Review bar** (v1's status-bar items), now with the worktree: `🟦 be-kling4 · ‹ File 2 of 4 ›  ↑ Change 2 of 5 ↓  ❌ Reject file  ✅ Accept file`. When the worktree has nothing pending it shows `🟦 be-kling4 · ✓ all accepted   [Open PR]`.

### 4.3 Why each line exists

- **Recording (mod):** on `tool.call` for `Edit`, `MultiEdit`, `Write`, `NotebookEdit`, after a successful edit, the mod appends one JSON line to `<worktree git dir>/inline-review/why.jsonl`:
  `{ ts, sessionId, file (absolute), prompt (the current user message), reasoning (Claude's last text before this tool call, ≤ 2,000 chars), newText (new_string / content, ≤ 20,000 chars) }`.
  The prompt comes from `prompt.submit` (as Overwatch's `currentPrompt`). The reasoning comes from `$.session.messages` (the last assistant text block before the tool use). For edits through `Bash` (sed, codegen), the record has `via: 'shell'` and the command, with no `newText`.
- **Matching (extension):** for a hunk, take the newest record for that file whose `newText` contains the hunk's added lines (trimmed, whitespace collapsed). Otherwise take the newest record for that file. Otherwise show "no record (changed outside Claude)".
- **Showing:** the hover on any line of a change (v1 showed it only where code was removed):
  ```
  🟦 be-kling4 · 3 lines added
  You asked: "add the kling 4 provider and its pricing seed"
  Claude: "Registering the provider in the factory so the pricing seed can resolve it…"
  ✅ Accept   ❌ Reject   💬 Ask   ⧉ Diff
  [removed lines as a diff block, as in v1, when any]
  ```
- `why.jsonl` is trimmed to the last 2,000 records **(call)**.

### 4.4 The gate: nothing ships unreviewed **(decided: A)**

- **Sessions and worktrees (call, from what's on disk):** a session usually starts in the main checkout and runs `git worktree add`, then works in one or more worktrees (often a pair such as `be-kling4` + `be-kling4-staging`). So everything is keyed by **the worktree of the edited file or the command's target directory**, never by the session's cwd alone. Each heartbeat lists the worktrees the session edited; Ask's `claude -p --resume` runs in **the session's own cwd** (where `--resume` can find it), with the worktree path in the prompt.
- **Held commands (call):** shipping commands (`git commit`, `git push`, `gh pr create`) and **index-changing** commands (`git add`, `git rm`, `git mv`, `git stash`, `git reset`, `git restore`, `git checkout -- <path>` / `git checkout <rev> -- <path>`, `git apply --cached`, `git update-index`). Since accepted means staged, a `git add -A` by Claude would otherwise accept everything unreviewed. While anything is pending, Claude can't stage; it doesn't need to, because Open PR does the commit.
- The mod hooks `tool.call` for `Bash`. If the command contains a held command, the mod takes the target worktree from `git -C <dir>` / `cd <dir> &&` in the command, or else the session's cwd. If that worktree is active and has anything pending (unstaged or untracked), it **denies** the call with:
  *"The user is reviewing changes in this worktree in their editor (N files pending). Don't commit, push or open a PR yet, and don't retry; carry on with other work or wait. The user will tell you when it's accepted."*
- Accepted means staged, so Claude's commit after review contains exactly what was accepted. **Exception (call):** the repos' husky `pre-commit` hooks (the frontend runs Prettier on staged files and re-stages them) may reformat accepted lines at commit time. That's allowed: it's the team's own formatter, it changes only formatting, and the PR shows it. No `--no-verify`.
- **After the PR is open (call):** the worktree stays active and gated until its PR is merged or closed (seen in the Worktrees view), so CI fixes and review-comment fixes are reviewed and gated too. It leaves the Review window while nothing is pending, and rejoins automatically when something new is pending. Once the PR is merged or closed, the marker is removed and the worktree is offered in Clean up.
- **Override:** `/inline-review gate off` for the session (it shows in the band as `gate off`).

### 4.5 Ask and Fix threads **(decided)**

- **UI:** VS Code's Comments API. A `CommentController` "Inline Review" opens a thread under a change, triggered by `💬 Ask` on the change's buttons or by selecting lines and running "Ask about selection". The thread header is `🟦 be-kling4 · lines 42–44`. The reply box has two actions in the thread toolbar: **Ask** and **Fix**.
- **Ask:** the extension runs, in the worktree's directory:
  `claude -p --resume <sessionId> --fork-session --allowedTools "Read,Grep,Glob" --output-format json "<prompt>"`.
  The prompt holds the file path, line range, the change as a diff, the why record, and the question. The answer is posted to the thread as "Claude (from the session)". This is a forked copy, so the live session isn't interrupted. If there's no sessionId, or the fork fails: `claude -p --model haiku --allowedTools "Read,Grep,Glob"`, posted as "Haiku (code only)". Timeout 120 s; the thread shows `thinking…` meanwhile.
- **Fix (decided: live session):** the extension appends a message to the worktree's inbox, `<worktree git dir>/inline-review/inbox.jsonl`:
  `{ id, ts, kind: 'fix', text, file, lines, threadId }`.
  The mod polls its inbox with `$.clock.after` every 2 s, only while the session is idle. A message goes in with `$.prompt.submit` as a normal user turn:
  *"Fix requested in the editor for `<file>` lines 42–44: <text>. Change only what's needed; the result will be reviewed."*
  The mod then writes `{ id, status: 'sent' }` to `outbox.jsonl`. The thread shows `queued` → `sent to 🟦 be-kling4` → (when the next turn ends) `done: review the new change below`.
- **No live session** (none registered for that worktree, or no heartbeat in 10 min): the thread says so, with **Start a session here**. That opens a terminal in the worktree running `claude --resume <lastSessionId>`, or plain `claude` when there's no last session.
- **Threads** persist in `<worktree git dir>/inline-review/threads.json` and are re-attached to their hunk by id, or by the nearest matching text after it moves.

### 4.6 Rejects reach Claude

When Gitam rejects a change, the extension appends `{ kind: 'note', text: 'The user rejected your change in <file> lines … (<first line>…). Don't redo it unless asked.' }` to the inbox. The mod adds pending notes as **context** to the next prompt (`prompt.submit`, as Overwatch does). It never starts a turn for a note.

### 4.7 Open PR

- It appears in the review bar and the Sessions view when a worktree has nothing pending and has staged or unpushed commits.
- **Base branch:** a quick pick of `main` / `staging`, defaulting to `staging` when the branch or worktree name ends with `-staging`, otherwise `main` **(call)**.
- **With a live session:** an inbox message `kind: 'pr'`:
  *"All changes in this worktree are reviewed and staged. Commit the staged changes (don't add anything else), push, and open a PR to <base> with gh. Write the title and description from the task context."*
  The gate is open because nothing is pending. The mod records the PR URL it sees in the `gh pr create` output (from `tool.call` Bash results) in the registry.
- **No live session:** the extension runs `git commit` (a message from a quick input, prefilled with the branch name), then `git push -u origin HEAD`, then `gh pr create --base <base> --fill`.

### 4.8 The sidebar **(decided: 1)**

A "Review" icon in the activity bar with three tree views. Each is refreshed on focus, on registry change, and every 2 min for GitHub data (backing off to 10 min on errors). Each has a refresh button.

1. **Sessions:** one row per active worktree:
   `🟦 be-kling4   4 files · ctx 61% · idle` (busy shows a spinner icon).
   Expand it to see its pending files (click one to open it at its first change), its threads, and its counters (§4.9). Row actions: Open PR, Remove from review.
2. **Pull requests:** for each repo in the registry (plus the workspace's own repos), two groups, **→ main** and **→ staging**. Any other base goes in **→ other**. A row: `#412 Add Kling 4 provider · be-kling4 · ✓ checks · approved` (draft shown dim). Click to open in the browser; the inline action jumps to its worktree if one exists. Data: `gh pr list --state open --json number,title,url,baseRefName,headRefName,isDraft,reviewDecision,statusCheckRollup --limit 100`.
3. **Worktrees:** every worktree of each repo (`git worktree list --porcelain`) with a status:
   `merged ✓` / `closed` / `PR open #412` / `no PR` / `missing folder` / `dirty` / `unpushed`.
   Merged/closed comes from `gh pr list --state all --json headRefName,state,number --limit 300`, matched by branch.
   - **Clean up**: one button, one confirm listing exactly what will happen. It runs `git worktree prune` for missing folders, `git worktree remove <path>` (never `--force`) for merged/closed worktrees that are clean and pushed, and `git branch -d <branch>` (never `-D`) for those branches. Anything dirty or unpushed is skipped and listed as such.
   - Per-row: Remove worktree, Open in review window, Open PR in browser.
- **`gh` missing or not logged in:** the PR and merged/closed parts show one row, "Install / log in to GitHub CLI (gh) to see PRs", and the rest still works.

### 4.9 Usage, context and counters

- **Source (call):** a status-line script shipped in `claude-plugin/statusline/snapshot.mjs`. Claude Code pipes its status JSON to the script on every update. The script writes `~/.claude/inline-review/usage/<session_id>.json`:
  `{ ts, sessionId, cwd, worktree (from workspace.git_worktree or cwd), model, contextPct: context_window.used_percentage, fiveHourPct, fiveHourResetsAt, sevenDayPct, sevenDayResetsAt }`.
  It then prints a status line. If the user already had a `statusLine` command, the script runs that command with the same stdin and prints its output, so their status line is unchanged.
- **Setup:** the command **"Inline Review: Set up usage tracking"** shows the exact change to `~/.claude/settings.json` (`statusLine.command`, chaining the previous one) and applies it only after confirmation.
- **Display:**
  - Status bar, always: `◷ 5h 34% · wk 12%` (amber ≥ 70 %, red ≥ 90 %). Tooltip: the reset times.
  - Per session in the Sessions view: `ctx 61%`.
  - The Claude band adds `· ctx 61% · 5h 34%`.
  - Data older than 10 min shows dimmed with "as of 14:02".
- **Counters** per worktree in `<git dir>/inline-review/stats.json`: accepted, rejected, asked, fixed, PRs opened. Shown in the Sessions view.
- **Risk to verify in the combat test:** whether Claude Desktop's Code tab runs the status-line command. If it doesn't, the mod writes `contextPct` from the last assistant message's usage in `$.session.messages`, and the plan-usage numbers show "—" until a terminal session refreshes them.

### 4.10 Heartbeats (the mod)

The mod writes `~/.claude/inline-review/sessions/<sessionId>.json`:
`{ sessionId, cwd, worktrees: [paths edited this session], state: 'busy' | 'idle', ts }`
on `session.start`, `turn.start` (busy), `turn.complete` (idle), and every 60 s while idle (from the same clock as the inbox poll). The registry links worktree → sessionId (latest editor wins).

## 5. Architecture

```
Claude Code / Desktop                         VS Code / Cursor (Review window)
┌────────────────────────────┐   files   ┌──────────────────────────────────────┐
│ mod (claude-plugin/hooks)  │──────────▶│ extension                            │
│  · auto-activate worktree  │  registry │  · v1 review core (unchanged model)  │
│  · why.jsonl recorder      │  why      │  · colors per worktree               │
│  · gate on commit/push/PR  │  sessions │  · Comments API threads (Ask/Fix)    │
│  · inbox poll → prompt     │◀──────────│  · sidebar: Sessions · PRs · Worktrees│
│  · heartbeats, PR URL      │  inbox    │  · usage status bar                  │
│ statusline/snapshot.mjs    │──usage──▶ │  · gh / git CLI, claude -p (Ask)     │
└────────────────────────────┘           └──────────────────────────────────────┘
```

- **No server, no sockets:** all communication goes through small files, either user-level in `~/.claude/inline-review/` or per worktree in `<git dir>/inline-review/`, so nothing is ever committed. Every write is atomic (write a temp file, then rename). JSONL is append-only; readers skip lines they can't parse.
- **Extension layering stays as in v1:** new pure logic goes in `src/core` / `src/review` (why matching, color assignment, worktree status, PR grouping, gate parsing helpers shared with the mod as plain JS). VS Code-only code goes in `src/ui`. Git and gh go in `src/git` (a new `gh.ts`).
- **Mod:** keeps Overwatch's rules: `$` only in top-level functions of `register.js`; pure helpers in separate files with tests; never `await $.ui.open`; every hook catches its own errors and calls `next`.

## 6. Correctness rules (additions to v1 §7)

1. **Gate parsing errs toward holding:** a command that mentions `git commit` / `git push` / `gh pr create` anywhere (including in `&&` chains and `bash -c`) is checked. If the target worktree can't be determined, use the session cwd.
2. **Inbox delivery is at most once:** the mod records delivered ids in `outbox.jsonl` before calling `$.prompt.submit`.
3. **Cleanup never forces:** `git worktree remove` without `--force`, `git branch -d` without `-D`. Any failure is reported per row and the rest continues.
4. **Registry merges by path:** two writers (mod, extension) each re-read the file, merge, and rename atomically. On a clash the last writer wins per entry, never per file.
5. **Secrets:** why records may contain whatever Claude wrote. They stay in the git dir, so they're never committed and never sent anywhere.

## 7. Quality bar

- Unit tests (vitest) for all new pure logic: color assignment (stable, collision-avoiding), why matching, gate command parsing (a table of 30+ real commands, including `cd x && git commit`, `git -C`, `bash -lc "..."`, `echo "git commit"` → hold as well, by rule 1), worktree status from `git worktree list --porcelain` plus PR data, PR grouping, the status-line snapshot parser, inbox/outbox delivery.
- Real-git tests for cleanup safety: a dirty worktree is skipped; an unpushed one is skipped; a merged clean one is removed; `missing folder` is pruned.
- Mod helpers tested like v1's `summary.js`.
- Manual combat test checklist in the README: 2 repos × 2 worktrees, a Fix while Claude is busy, a commit attempt before review, Open PR to staging, cleanup of a merged worktree, usage numbers in Desktop and in the terminal.

## 8. Milestones

1. **Look and colors:** emoji buttons, per-worktree hues, the review bar with the worktree name.
2. **Auto-activation and the Review window:** the mod's auto-activate, the registry, `Review.code-workspace`, Open in editor → the Review window.
3. **Why:** the mod's recorder, the extension's matcher, the hover on every changed line.
4. **Gate.**
5. **Ask and Fix threads:** Comments API, `claude -p` fork for Ask, inbox/outbox for Fix, reject notes.
6. **Open PR.**
7. **Sidebar:** Sessions, Pull requests (→ main / → staging), Worktrees with Clean up.
8. **Usage and context:** the status-line snapshot, setup command, status bar, band.
9. **Combat test** with real sessions, then fix what it finds.

**Spikes first (call):** at the start of milestone 2, three 30-minute checks in Claude Desktop's Code tab *and* the terminal decide the fallbacks: (a) can `$.prompt.submit` start a turn in an idle session? (b) does `$.clock.after` keep firing while idle? (c) does the status-line command run? If (a) fails in Desktop, Fix and Open PR fall back to "copy this message" plus a toast in the band, and the inbox is delivered at the next user prompt instead.

## 9. Left to the builder

- Exact palette RGB values and alphas (they must read on dark and light themes).
- Poll intervals within the stated bounds; debounce values.
- The tree item icons and the exact wording of the tree rows, within the samples above.
- How the thread UI shows `thinking…` (comment placeholder vs label).
- Whether `gh` calls run per repo in parallel or in sequence.
