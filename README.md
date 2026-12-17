<p align="center">
  <img src="media/icon.png" width="96" height="96" alt="Redline logo">
</p>

<h1 align="center">Redline</h1>

<p align="center">
  <strong>Let Claude Code run fast. Nothing reaches git until you've looked at it.</strong><br>
  Every change Claude makes lands in the file with <b>Accept</b> and <b>Reject</b> on it, in VS Code or Cursor, while Claude keeps working.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=gitam.redline-inline-review"><b>VS Code Marketplace</b></a> ·
  <a href="https://open-vsx.org/extension/gitam/redline-inline-review"><b>Open VSX</b></a> (Cursor, Windsurf, VSCodium) ·
  <a href="LICENSE">MIT</a> · free, and nothing leaves your machine
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#how-you-use-it">How you use it</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="#faq">FAQ</a>
</p>

<p align="center">
  <img src="docs/images/redline-review.png" alt="Redline in VS Code: Claude's changes highlighted in the file with Accept and Reject above each one, and the Review panel listing every change" width="100%">
</p>

## Why Redline

Claude Code works fast, often in several sessions at once. The catch: you stop seeing your own code change. Redline puts every edit back in front of you, **in the file, where it happened**, so you keep or drop each one in a second, and Claude never waits for you.

- **See every change in place.** New code is highlighted, removed code shows in red, each worktree has its own color.
- **Decide per change.** ✓ Accept, ✕ Reject, ask Claude about it, or see the prompt that made it.
- **Catches everything Claude changed.** Edits through Claude's edit tools and files it changed by running commands.
- **Your own work stays out.** Only what Claude changed is up for review, never your uncommitted work.
- **Nothing is lost.** Reject is a normal edit (Cmd+Z undoes it), and History can undo any accept or reject.
- **Talk back.** Ask about a change or ask for a fix, and the note goes to the Claude session that made it.

### How it's different

| | Claude Code's own diff | Review the whole diff at the end | **Redline** |
| --- | --- | --- | --- |
| Claude keeps working while you review | Only if you auto-accept and review later | Yes | **Yes** |
| Review in the file, change by change | One edit at a time, before it's written | Usually one big diff | **Yes, after it's written** |
| Your own edits kept apart from Claude's | Yes | No, it's one diff against git | **Yes** |
| Several sessions and worktrees in one list | No | No | **Yes** |
| Undo a single accept or reject later | No | No | **Yes** |

## Install

You need **git**, **[Claude Code](https://docs.claude.com/en/docs/claude-code)** and **VS Code** or **Cursor**, on **macOS or Linux**.

> **Windows:** not supported yet, because the Claude plugin still uses Unix commands. It's next on the list.

### From the extension store

1. Install **Redline** from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=gitam.redline-inline-review), or search for "Redline Claude" in the Extensions view. Cursor and other VS Code forks get it from [Open VSX](https://open-vsx.org/extension/gitam/redline-inline-review).
2. Click **Install plugin** when Redline asks. This adds the Redline plugin to Claude Code, from this GitHub repo.
3. Open Redline → **Controls** → **Rich mode** to get the real Accept / Reject buttons, then quit your editor completely (Cmd+Q) and open it again.

Updates come through the Extensions view, like any extension.

### From source

You also need **Node.js 20.19+ or 22.12+**.

```bash
git clone https://github.com/GitamShimoni/Redline.git
cd Redline
npm run setup
```

Then **quit your editor completely** (Cmd+Q) and open it again. That's it.

> **Tip:** Claude sessions that were already open pick Redline up after you type `/reload-plugins` in them.

<details>
<summary><b>What <code>npm run setup</code> does</b></summary>

<br>

- Builds the extension and installs it into every VS Code and Cursor it finds.
- Turns on **rich mode** (Cursor-style blocks with real buttons) in those editors.
- Installs the Redline plugin into Claude Code.
- Remembers this folder, so updates come from it.

It doesn't use sudo, doesn't touch your shell profile, and downloads nothing but npm packages.

</details>

**Update a source install:** `git pull && npm run setup`, then quit and reopen the editor.

## How you use it

**1. Work with Claude as usual.** Just before Claude first edits a file, Redline saves how the file looked. Above Claude's prompt, a band follows along:

```text
◆ Claude is editing ━━ · 2 files
◆ 4 files to review   [api 3] [web 1]          [Review] [Accept all]
  ↳ Added discount codes and simplified the subtotal.
◆ ✓ All reviewed
```

**2. Review in your editor.** Click **Review** (or open any changed file). Each change is a block in the file: red rows are what Claude removed, green is what it wrote, and the buttons sit right on top:

| Button | What it does |
| --- | --- |
| **Accept** <kbd>⌥⌘Y</kbd> | Keeps the change. Your file isn't touched; Redline just stops asking about it. |
| **Reject** <kbd>⌥⌘N</kbd> | Puts the old lines back, as a normal edit you can undo with Cmd+Z. |
| **Ask** | Opens a thread on this change: ask Claude about it, or ask it to fix something. |
| **Why** | Shows what you asked and what Claude said when it made the change. |
| **Diff** | Opens the full diff of the file. |
| **⌃ 3/4 ⌄** · **‹ 1/2 ›** | Jump to the previous / next change, and the previous / next file. |

<p align="center">
  <img src="docs/images/blocks.png" alt="Two Redline blocks: the lines Claude removed in red, the new code in green, and Reject and Accept buttons with Ask, Why and Diff above each change" width="100%">
</p>

**Teach it once.** After a reject, a small **Why?** shows in the status bar for a few seconds. Ignore it, or click it and say why ("no comments", "use our logger"). Claude hears the reason with your next prompt. When you give the same reason three times, a quiet **Rule?** offers to add it to the project's `CLAUDE.md`, so Claude stops doing it. Turn it off with `redline.learnFromRejects`.

**3. Move on.** The bar at the bottom jumps to the next change and the next file, and opens the next file when one is done. **Accept all** in Claude's band takes everything at once, and you can still undo it from History.

### The Redline sidebar

| Panel | What's in it |
| --- | --- |
| **Review** | Repository → worktree → Claude session → file → change, with counts. Click to jump. |
| **History** | Every accept and reject, each with **↶ Undo**. |
| **Pull Requests** | Open PRs per repo (needs the `gh` CLI), and **Open PR** for a finished worktree. |
| **Worktrees** | Your worktrees with their status, and one-click cleanup of merged ones. |
| **Controls** | On / off, updates, rich mode, Claude usage, and your picture in the band. |

### In Claude

| Command | What it does |
| --- | --- |
| `/redline` | What's waiting for review |
| `/redline open` | Open the review in your editor |
| `/redline editor cursor` · `code` | Choose which editor opens |
| `/redline off` · `on` | Turn Redline off or on, in Claude and the editor together |

## Keyboard shortcuts

| | Mac | Windows / Linux |
| --- | --- | --- |
| Accept the change at the cursor | <kbd>⌥</kbd><kbd>⌘</kbd><kbd>Y</kbd> | <kbd>Ctrl</kbd><kbd>Alt</kbd><kbd>Y</kbd> |
| Reject the change at the cursor | <kbd>⌥</kbd><kbd>⌘</kbd><kbd>N</kbd> | <kbd>Ctrl</kbd><kbd>Alt</kbd><kbd>N</kbd> |
| Next / previous change | <kbd>⌥</kbd><kbd>]</kbd> / <kbd>⌥</kbd><kbd>[</kbd> | <kbd>Alt</kbd><kbd>]</kbd> / <kbd>Alt</kbd><kbd>[</kbd> |
| Next / previous file | <kbd>⌥</kbd><kbd>⇧</kbd><kbd>]</kbd> / <kbd>⌥</kbd><kbd>⇧</kbd><kbd>[</kbd> | <kbd>Alt</kbd><kbd>Shift</kbd><kbd>]</kbd> / <kbd>Alt</kbd><kbd>Shift</kbd><kbd>[</kbd> |
| List of all changes | <kbd>⌥</kbd><kbd>⌘</kbd><kbd>R</kbd> | <kbd>Ctrl</kbd><kbd>Alt</kbd><kbd>R</kbd> |
| Turn Redline on / off | <kbd>⌥</kbd><kbd>⌘</kbd><kbd>⇧</kbd><kbd>O</kbd> | <kbd>Ctrl</kbd><kbd>Alt</kbd><kbd>Shift</kbd><kbd>O</kbd> |

## How it works

Redline has two parts that talk through files only:

- **The Claude Code plugin** (`claude-plugin/`) saves a copy of each file just before Claude's first edit to it: the **baseline**. It also notes why each change was made, and shows the band above the prompt.
- **The editor extension** (this repo) compares each file with its baseline and draws the difference.

```text
pending  =  file now ≠ its baseline
accept   =  move the baseline forward (your file isn't touched)
reject   =  write the baseline lines back (undoable)
```

Everything stays on your machine, inside each repo's `.git/inline-review/` and `~/.claude/inline-review/`. Nothing is committed, pushed or sent anywhere.

## FAQ

<details>
<summary><b>I don't see the Accept / Reject buttons</b></summary>

<br>

Make sure the file is one Claude changed in this session (the status bar shows how many files are waiting). If you just installed, **quit the editor completely** and reopen it; reloading the window isn't enough for rich mode. Redline → **Controls** shows what's missing and fixes it in one click.

</details>

<details>
<summary><b>The band doesn't show above Claude's prompt</b></summary>

<br>

It appears once Claude edits a file. In sessions that were open before you installed, type `/reload-plugins`. In Claude Desktop, start a new session.

</details>

<details>
<summary><b>Does it stage or commit anything?</b></summary>

<br>

It never commits. Accept also stages the change in git only when git's staged version still matches the old one (setting: `redline.stageOnAccept`), so your own staging is never overwritten.

</details>

<details>
<summary><b>Can I put my own picture in the band?</b></summary>

<br>

Redline → **Controls** → **Band picture**, and pick an `.svg`, `.png` or `.jpg` (64×64 is plenty). **Back to the Redline mark** undoes it.

</details>

<details>
<summary><b>How do I turn it off?</b></summary>

<br>

`/redline off` in Claude, the ⏻ button in the sidebar, or <kbd>⌥</kbd><kbd>⌘</kbd><kbd>⇧</kbd><kbd>O</kbd>. One switch covers Claude and the editor, and nothing in git or your files changes.

</details>

<details>
<summary><b>Install without the script</b></summary>

<br>

Clone this repo (the Claude plugin installs from it), run `npm ci && npm run package`, and install the `redline-inline-review-<version>.vsix` it makes via Extensions → `⋯` → **Install from VSIX…**. Then open Redline → **Controls**, which installs the Claude plugin and turns on rich mode.

</details>

## Develop

```bash
npm ci
npm run check      # lint, format, types, tests
npm run package    # builds redline-inline-review-<version>.vsix
```

To publish a release to the Marketplace and Open VSX, follow [`RELEASING.md`](RELEASING.md).

Press <kbd>F5</kbd> in VS Code to run the extension from source. [`CLAUDE.md`](CLAUDE.md) describes the architecture and the rules the code keeps.

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/GitamShimoni/Redline/issues).

If Redline saves you time, a rating on the [Marketplace](https://marketplace.visualstudio.com/items?itemName=gitam.redline-inline-review&ssr=false#review-details) or [Open VSX](https://open-vsx.org/extension/gitam/redline-inline-review) helps other people find it.

## License

[MIT](LICENSE) © Gitam Shimoni
