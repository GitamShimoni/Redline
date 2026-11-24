// Pure parts of the Controls panel (no `vscode`), unit-tested.

export const PLUGIN = 'inline-review@inline-review'

/** "1.10.0" > "1.9.3" */
export function newerVersion(a: string, b: string): boolean {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}

/** The installed version of the Claude plugin, from Claude Code's installed_plugins.json (any of its formats). */
export function installedPluginVersion(json: string | null): string | null | undefined {
  if (!json) return undefined
  try {
    const all = JSON.parse(json) as { plugins?: Record<string, unknown> }
    const entry = (all.plugins ?? (all as Record<string, unknown>))[PLUGIN]
    if (!entry) return undefined
    const one = (Array.isArray(entry) ? entry[0] : entry) as { version?: string } | undefined
    return one?.version ?? null
  } catch {
    return undefined
  }
}

/** The newest inline-review-<version>.vsix in a folder. */
export function newestVsix(names: string[]): { name: string; version: string } | undefined {
  let best: { name: string; version: string } | undefined
  for (const name of names) {
    const m = /^inline-review-(\d+\.\d+\.\d+)\.vsix$/.exec(name)
    if (m && (!best || newerVersion(m[1]!, best.version))) best = { name, version: m[1]! }
  }
  return best
}
