# CLAUDE.md

Inline Review: a VS Code / Cursor extension that shows pending (unstaged) changes inline, Cursor-agent style, with Accept / Reject per change. **The git index is "accepted".** Plus a tiny Claude Code mod in `claude-plugin/` that shows "N files to review" above the prompt.

Design: `docs/specs/2026-11-21-inline-review-design.md` (v1) and `docs/specs/2026-11-21-inline-review-v2-design.md` (v2: worktree colors, why records, gate, Ask/Fix, Open PR, sidebar, usage). Plans in `docs/plans/`.

## Commands

```bash
npm ci
npm run check      # lint + format:check + typecheck + tests (run before finishing)
npm test           # vitest: core, git (real git in temp repos), actions, model, UI planners, mod helpers
npm run build      # esbuild -> dist/extension.js
npm run package    # .vsix (install: code --install-extension inline-review-*.vsix; Cursor: Install from VSIX)
```

Debug in VS Code: open this folder, F5 ("Run Extension" with `--extensionDevelopmentPath=${workspaceFolder}`), after `npm run build` or `npm run watch`.

## Layers (dependencies point down only)

- `src/core/` — pure text/hunk logic. Lines keep their terminators so joins are byte-exact. **No `vscode` import** (ESLint enforces).
- `src/git/` — git CLI via `execFile`. `Git` serializes writes; `exclusive(fn)` runs a read-decide-write sequence atomically. **No `vscode`.**
- `src/review/` — `actions.ts` (accept/reject against the `Doc` interface), `model.ts` (repos, active flag, pending list, per-file review). **No `vscode`.**
- `src/ui/` — VS Code only: `store.ts` (events, debounce, git-extension API), `editorUi.ts` (decorations, lenses, hover, status bar, index content provider), `commands.ts`, `plan.ts` (pure planners, unit-tested).
- `claude-plugin/hooks/lib/` — pure JS shared by the mod AND the extension (colors, registry, gate parsing, why matching, inbox, usage, worktree/PR status). The extension imports them through esbuild. Unit-tested in `test/lib/`.
- Communication between mod and extension is files only: `~/.claude/inline-review/` (registry.json, sessions/, usage/, Review.code-workspace) and `<worktree git dir>/inline-review/` (active, why.jsonl, inbox.jsonl, outbox.jsonl, threads.json, stats.json). Atomic writes; JSONL readers skip bad lines.
- `test/mod/register.test.ts` runs the mod against a fake host with real git: keep it passing when changing `register.js`.
- `claude-plugin/` — Claude Code mod. Every `$` use must be in a top-level function of `hooks/register.js`. Pure helpers in `hooks/summary.js`. Never `await $.ui.open`; never let a hook failure block the turn.

## Invariants

- Accept never writes the working file. Partial accept writes an index blob (`hash-object -w --stdin --path` + `update-index --cacheinfo`), never `git add`.
- Reject edits through `WorkspaceEdit` (undoable) and saves only if the document was clean before.
- Hunk ids are content + neighbouring lines + ordinal, never line numbers. Actions re-resolve the id inside the repo queue; a missing id is a no-op ("Change moved").
- Index text is read with filters (`cat-file --filters --path`), so autocrlf / .gitattributes are respected. Binary, LFS, too-large and conflicted files are file-level only.
- A repo is active iff `$(git rev-parse --git-path inline-review/active)` exists. Only Start / Accept-baseline ever run `git add -A`.

## Conventions

TypeScript strict, Prettier (no semicolons, single quotes, width 120). New behavior gets a test at the lowest layer that can hold it (core > git > actions/model > plan). The VS Code layer has no automated tests; keep it thin.
