# CLAUDE.md

Product name: **Redline** (extension id `gitam.redline-inline-review`, renamed from `gitam.redline` because the Marketplace already had a "redline"; plugin `redline@redline`, command ids and settings `redline.*`). Data folders keep their old names on purpose: `~/.claude/inline-review/` and `<git dir>/inline-review/` (renaming them would break existing baselines and the status-line script).

Redline: a VS Code / Cursor extension that shows Claude's pending changes inline, Cursor-agent style, with Accept / Reject per change. **Accepted = the baseline**: a copy of each file taken by the Claude plugin just before Claude's first edit (`<git dir>/inline-review/baselines.json` + `baselines/<key>`). Pending = baseline ≠ file now. Plus a tiny Claude Code mod in `claude-plugin/` that shows "N files to review" above the prompt.

Design: `docs/specs/2026-11-21-inline-review-design.md` (v1) and `docs/specs/2026-11-21-inline-review-v2-design.md` (v2: worktree colors, why records, Ask/Fix, Open PR, sidebar, usage). Plans in `docs/plans/`.

## Commands

```bash
npm ci
npm run check      # lint + format:check + typecheck + tests (run before finishing)
npm test           # vitest: core, git (real git in temp repos), actions, model, UI planners, mod helpers
npm run build      # esbuild -> dist/extension.js
npm run package    # .vsix (install: code --install-extension redline-inline-review-*.vsix; Cursor: Install from VSIX)
```

Debug in VS Code: open this folder, F5 ("Run Extension" with `--extensionDevelopmentPath=${workspaceFolder}`), after `npm run build` or `npm run watch`.

## Shipping: `~/Documents/redline` is the single source of truth

Worktrees and agents never hand out a build of their own. When work is done and the user has asked to commit it, run `npm run ship` from the worktree: it merges the branch into `main` at `~/Documents/redline`, runs the checks, bumps the patch version (and the Claude plugin's when `claude-plugin/` changed), commits that, and builds the `.vsix` there. Controls installs from that folder. It stops, changing nothing, if this worktree or that checkout has uncommitted work, or if the merge conflicts (then merge `main` into the branch, resolve, commit, ship again). Don't bump versions by hand.

## Layers (dependencies point down only)

- `src/core/` — pure text/hunk logic. Lines keep their terminators so joins are byte-exact. **No `vscode` import** (ESLint enforces).
- `src/git/` — git CLI via `execFile`. `Git` serializes writes; `exclusive(fn)` runs a read-decide-write sequence atomically. **No `vscode`.**
- `src/review/` — `actions.ts` (accept/reject against the `Doc` interface), `model.ts` (repos, active flag, pending list, per-file review). **No `vscode`.**
- `src/ui/` — VS Code only: `store.ts` (events, debounce, git-extension API), `editorUi.ts` (decorations, lenses, hover, status bar, index content provider), `commands.ts`, `plan.ts` (pure planners, unit-tested).
- `claude-plugin/hooks/lib/` — pure JS shared by the mod AND the extension (colors, registry, sessions, why matching, inbox, usage, worktree/PR status). The extension imports them through esbuild. Unit-tested in `test/lib/`.
- Communication between mod and extension is files only: `~/.claude/inline-review/` (registry.json, sessions/, usage/, Review.code-workspace) and `<worktree git dir>/inline-review/` (active, baselines.json, baselines/, history.jsonl, history/, why.jsonl, inbox.jsonl, outbox.jsonl, threads.json, stats.json). Atomic writes; JSONL readers skip bad lines.
- `test/mod/register.test.ts` runs the mod against a fake host with real git: keep it passing when changing `register.js`.
- `claude-plugin/hooks/band.js` — the band above the prompt, pure (`bandView`, pictures, summaries); unit-tested with a check that only documented element props are used.
- `claude-plugin/` — Claude Code mod. Every `$` use must be in a top-level function of `hooks/register.js`. Pure helpers in `hooks/summary.js`. Never `await $.ui.open`; never let a hook failure block the turn.

## Claude Desktop gotchas (learned the hard way)

- **Claude Code validates `ui.render` trees per surface, and drops the whole band when one fails.** The terminal and VS Code accept trees that Desktop refuses, so "works in VS Code" proves nothing for Desktop. Known rule: the host's own node (what `next(e)` returns) must not sit under a `Box` with layout props like `minWidth` (the band vanished in Desktop for this until 1.0.13). Wrap it with `flexDirection` only; `test/mod/register.test.ts` guards this.
- **Check a Desktop render for real:** run Desktop's bundled CLI (`~/Library/Application Support/Claude/claude-code/<version>/…/MacOS/claude`) with `-p --input-format stream-json --output-format stream-json --verbose --debug-file <f> --plugin-dir <worktree>/claude-plugin`, make an edit, then send a `control_request` `{subtype: 'ui_render', surface: 'desktop', component: 'AbovePrompt', instance_id: 'above-prompt', props: {}}`. A refused tree shows up in the debug file as `ui.render hook skipped: returned the wrong shape`.
- **Desktop loads the plugin from the marketplace folder** (`~/Documents/redline/claude-plugin`), not from `~/.claude/plugins/cache/`. Edits to the cache do nothing.
- **Desktop puts `<system-reminder>` blocks in front of the prompt text** in `prompt.submit`. Read what the person typed through `userText()` (`hooks/summary.js`), never `e.text` directly.
- **Desktop creates session worktrees in `<repo>/.claude/worktrees/`.** Keep `.claude/**` in `.vscodeignore`, or the `.vsix` swallows every worktree (1.0.13 was 194 MB).

## Invariants

- Accept never writes the working file: it moves the baseline (`src/review/baselines.ts`), and stages only when git's index equals the old baseline (`stageOnAccept`), via an index blob, never `git add`.
- The first baseline wins: the plugin snapshots in `tool.call` before `next(e)`, and never overwrites an entry. The editor drops an entry when the file is back to it.
- Every accept/reject records a history entry with the text Undo restores (`src/review/history.ts`).
- Reject edits through `WorkspaceEdit` (undoable) and saves only if the document was clean before.
- Hunk ids are content + neighbouring lines + ordinal, never line numbers. Actions re-resolve the id inside the repo queue; a missing id is a no-op ("Change moved").
- A repo is active iff `$(git rev-parse --git-path inline-review/active)` exists or its baselines.json has entries. Binary and too-large files are file-level only.

## Releasing

- Bump `version` in `package.json` for every editor change, and in `claude-plugin/.claude-plugin/plugin.json` for every change under `claude-plugin/`: Claude Code caches the plugin by version, so an unbumped change never reaches anyone.
- Public releases: after `npm run ship`, run `npm run publish:vscode` and `npm run publish:openvsx` in `~/Documents/redline` (tokens in `VSCE_PAT` / `OVSX_PAT`; full steps in `RELEASING.md`). The Marketplace needs `--allow-proposed-apis editorInsets` (rich mode). A store install has no Redline clone: Controls then installs the Claude plugin from the GitHub marketplace `GitamShimoni/Redline` and hides the updates folder. The extension carries the plugin version it was built with (`__REDLINE_PLUGIN_VERSION__`, set in `esbuild.mjs`) and offers that update; it comes from GitHub, so push `main` when you publish. Add a line to `CHANGELOG.md` for every user-facing change.
- Teammates install and update with `npm run setup` (`scripts/install.mjs`): it rebuilds, installs into every VS Code / Cursor found, turns on rich mode, installs the plugin, and writes the clone's path to `~/.claude/inline-review/source` (the Controls panel's updates folder).

## Conventions

TypeScript strict, Prettier (no semicolons, single quotes, width 120). New behavior gets a test at the lowest layer that can hold it (core > git > actions/model > plan). The VS Code layer has no automated tests; keep it thin.
