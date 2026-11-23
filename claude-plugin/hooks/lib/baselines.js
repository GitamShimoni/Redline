// Baselines: what a file looked like before Claude first changed it. What's left to review is always
// (baseline → file now). Shared by the Claude plugin (adds baselines) and the editor (accept moves them).
//
// <worktree git dir>/inline-review/baselines.json   { files: { [absPath]: Entry } }
// <worktree git dir>/inline-review/baselines/<key>  the baseline text (absent when the file didn't exist)
//
// Entry = { key, existed, ts, sessionId?, binary? }

import { parseJson } from './jsonl.js'

/** A stable 64-bit hex key for a path (two FNV-1a passes): file names for baseline texts. */
export function baselineKey(path) {
  const fnv = (seed) => {
    let h = seed >>> 0
    for (let i = 0; i < path.length; i++) {
      h ^= path.charCodeAt(i)
      h = Math.imul(h, 16777619) >>> 0
    }
    return h.toString(16).padStart(8, '0')
  }
  return fnv(2166136261) + fnv(0x811c9dc5 ^ 0x5bd1e995)
}

export function parseManifest(text) {
  const m = parseJson(text, {})
  return { files: m && m.files && typeof m.files === 'object' ? m.files : {} }
}

/** Adds a baseline for a file, unless it already has one (the first snapshot wins). */
export function addBaseline(manifest, path, entry) {
  if (manifest.files[path]) return manifest
  return { files: { ...manifest.files, [path]: { key: baselineKey(path), ts: Date.now(), ...entry } } }
}

export function updateBaseline(manifest, path, patch) {
  if (!manifest.files[path]) return manifest
  return { files: { ...manifest.files, [path]: { ...manifest.files[path], ...patch } } }
}

export function dropBaseline(manifest, path) {
  const files = { ...manifest.files }
  delete files[path]
  return { files }
}

/** True when a text can be reviewed line by line (not binary, not huge). */
export function reviewableText(text, maxBytes = 1024 * 1024) {
  return typeof text === 'string' && text.length <= maxBytes && !text.includes('\u0000')
}

/** The note Claude gets once per session, so it works well with line-by-line review. */
export const SESSION_NOTE = [
  'Inline Review is on: the user reviews your edits line by line in their editor (accept / reject per change).',
  '- If the user rejects a change, you get a note about it. Do not redo rejected changes unless asked.',
  "- Don't rewrite or reformat code you didn't need to change: small, focused edits are easier to review.",
  '- Commit, push or open a PR only when the user asks for it.',
  '- For parallel work, the user may start sessions in separate worktrees (claude --worktree <name>).',
].join('\n')
