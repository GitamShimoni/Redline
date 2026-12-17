// Pure parts of the Controls panel (no `vscode`), unit-tested.

export const PLUGIN = 'redline@redline'
/** The plugin marketplace on GitHub: used when the extension came from a store and no Redline clone is here */
export const GITHUB_MARKETPLACE = 'GitamShimoni/Redline'
/** The plugin's name before it was Redline: removed when Redline is installed */
export const OLD_PLUGIN = 'inline-review@inline-review'

/** "1.10.0" > "1.9.3" */
export function newerVersion(a: string, b: string): boolean {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}

/**
 * The Claude plugin version to offer: the newer of the Redline clone's (null without a clone) and the one this
 * extension was built with, so a store install still learns about plugin updates.
 */
export function latestPlugin(fromSource: string | null, bundled: string | null): string | null {
  if (!fromSource) return bundled
  if (!bundled) return fromSource
  return newerVersion(bundled, fromSource) ? bundled : fromSource
}

/** The installed version of the Claude plugin, from Claude Code's installed_plugins.json (any of its formats). */
export function installedPluginVersion(json: string | null, id = PLUGIN): string | null | undefined {
  if (!json) return undefined
  try {
    const all = JSON.parse(json) as { plugins?: Record<string, unknown> }
    const entry = (all.plugins ?? (all as Record<string, unknown>))[id]
    if (!entry) return undefined
    const one = (Array.isArray(entry) ? entry[0] : entry) as { version?: string } | undefined
    return one?.version ?? null
  } catch {
    return undefined
  }
}

/** The extension's id before it was renamed for the Marketplace ("redline" was taken there) */
export const OLD_EXTENSION_ID = 'gitam.redline'

/** The newest redline-inline-review-<version>.vsix in a folder. */
export function newestVsix(names: string[]): { name: string; version: string } | undefined {
  let best: { name: string; version: string } | undefined
  for (const name of names) {
    const m = /^redline-inline-review-(\d+\.\d+\.\d+)\.vsix$/.exec(name)
    if (m && (!best || newerVersion(m[1]!, best.version))) best = { name, version: m[1]! }
  }
  return best
}

interface Window {
  utilization?: number | null
  resets_at?: string | null
}

/** The API's answer as a usage snapshot (the shape the status-line script writes). Pure. */
export function snapshotFromApi(body: { five_hour?: Window | null; seven_day?: Window | null }, now: number) {
  const secs = (t?: string | null) => (t ? Math.round(Date.parse(t) / 1000) : null)
  return {
    sessionId: 'account',
    ts: now,
    fiveHourPct: body.five_hour?.utilization ?? null,
    sevenDayPct: body.seven_day?.utilization ?? null,
    fiveHourResetsAt: secs(body.five_hour?.resets_at),
    sevenDayResetsAt: secs(body.seven_day?.resets_at),
  }
}

/** Reviews (accepts + rejects) before Controls quietly offers to rate Redline: enough to have an opinion. */
export const RATE_AFTER = 25

export interface Store {
  name: string
  url: string
}

/** Where this editor installs extensions from: VS Code uses the Marketplace, Cursor and the others Open VSX. */
export function storeFor(appName: string): Store {
  return /^visual studio code/i.test(appName)
    ? {
        name: 'the Marketplace',
        url: 'https://marketplace.visualstudio.com/items?itemName=gitam.redline-inline-review&ssr=false#review-details',
      }
    : { name: 'Open VSX', url: 'https://open-vsx.org/extension/gitam/redline-inline-review' }
}

/** Whether Controls shows the rating line: after enough reviews, until rated or hidden. */
export function showRate(reviewed: number, answered: boolean): boolean {
  return !answered && reviewed >= RATE_AFTER
}
