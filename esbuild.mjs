import * as esbuild from 'esbuild'

const watch = process.argv.includes('--watch')
const ctx = await esbuild.context({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'dist/extension.js',
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['vscode'],
  sourcemap: true,
  minify: !watch,
  logLevel: 'info',
})
// The status-line script, self-contained, copied to ~/.claude/inline-review/ by "Set up usage tracking"
const snapshot = await esbuild.context({
  entryPoints: ['claude-plugin/statusline/snapshot.mjs'],
  bundle: true,
  outfile: 'dist/snapshot.mjs',
  platform: 'node',
  format: 'esm',
  target: 'node18',
  logLevel: 'info',
})
if (watch) {
  await ctx.watch()
  await snapshot.watch()
} else {
  await ctx.rebuild()
  await snapshot.rebuild()
  await ctx.dispose()
  await snapshot.dispose()
}
