// One color per worktree, also shown as an emoji square so it reads in plain-text UI.

export const PALETTE = Object.freeze([
  { name: 'blue', emoji: '🟦', rgb: [56, 132, 255] },
  { name: 'green', emoji: '🟩', rgb: [46, 180, 90] },
  { name: 'orange', emoji: '🟧', rgb: [245, 140, 30] },
  { name: 'purple', emoji: '🟪', rgb: [160, 90, 230] },
  { name: 'red', emoji: '🟥', rgb: [230, 70, 70] },
  { name: 'yellow', emoji: '🟨', rgb: [230, 200, 40] },
  { name: 'brown', emoji: '🟫', rgb: [160, 110, 70] },
  { name: 'gray', emoji: '⬜', rgb: [150, 150, 160] },
])

function hash(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * A hue for this worktree path: stable, and moved to the next free hue when another active worktree has it.
 * @param {string} path
 * @param {string[]} [used]
 * @returns {string}
 */
export function assignColor(path, used = []) {
  const start = hash(String(path)) % PALETTE.length
  const taken = new Set(used)
  for (let i = 0; i < PALETTE.length; i++) {
    const c = PALETTE[(start + i) % PALETTE.length]
    if (!taken.has(c.name)) return c.name
  }
  return PALETTE[start].name
}

/** @returns {{ name: string, emoji: string, rgb: number[] }} */
export function paletteEntry(name) {
  return PALETTE.find((c) => c.name === name) || PALETTE[PALETTE.length - 1]
}
