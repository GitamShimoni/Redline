import { paletteEntry } from './colors.js'

/** The Review window's .code-workspace: one folder per worktree under review, named with its color. */
export function workspaceJson(entries) {
  return {
    folders: entries.map((e) => ({
      path: e.path,
      name:
        paletteEntry(e.color).emoji +
        ' ' +
        (e.repoName ? e.repoName + '/' : '') +
        (e.name || e.path.split(/[\\/]/).pop()),
    })),
    settings: { 'redline.reviewWindow': true },
  }
}
