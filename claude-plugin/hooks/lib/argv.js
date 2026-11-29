// Rich mode's switch: the editor's argv.json lists the extensions allowed to use proposed APIs.
// Pure; shared by the editor extension and scripts/install.mjs.

/**
 * The editor's runtime-arguments file (where proposed APIs are switched on), by app.
 * @param {string} appName e.g. "Visual Studio Code", "Cursor"
 * @param {string} home the user's home folder
 * @returns {string}
 */
export function argvPath(appName, home) {
  const dir = /cursor/i.test(appName)
    ? '.cursor'
    : /windsurf/i.test(appName)
      ? '.windsurf'
      : /codium/i.test(appName)
        ? '.vscode-oss'
        : /insiders/i.test(appName)
          ? '.vscode-insiders'
          : '.vscode'
  return home + '/' + dir + '/argv.json'
}

/** Replaces JSONC comments with spaces while keeping exact string offsets and string literals intact. */
function maskComments(s) {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '"') {
      const start = i++
      while (i < s.length && s[i] !== '"') i += s[i] === '\\' ? 2 : 1
      out += s.slice(start, i + 1)
    } else if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') {
        out += ' '
        i++
      }
      if (i < s.length) out += '\n'
    } else if (c === '/' && s[i + 1] === '*') {
      const close = s.indexOf('*/', i + 2)
      const end = close < 0 ? s.length : close + 2
      out += s.slice(i, end).replace(/[^\n]/g, ' ')
      i = end - 1
    } else {
      out += c
    }
  }
  return out
}

/**
 * argv.json with our extension added to "enable-proposed-api". The file is JSON with comments, so it's
 * edited as text: extend the existing list, or add the key before the last brace.
 * @param {string} text the file's text ('' when there is none)
 * @param {string} id the extension id, e.g. "gitam.redline"
 * @returns {string}
 */
export function withProposedApi(text, id) {
  const masked = maskComments(text)
  if (masked.includes(`"${id}"`)) return text
  const list = /("enable-proposed-api"\s*:\s*\[)([^\]]*)\]/.exec(masked)
  if (list) {
    const arrStart = list.index + list[1].length
    const arrEnd = list.index + list[0].length - 1
    const origInner = text.slice(arrStart, arrEnd)
    const at = lastToken(origInner)
    if (at < 0) return text.slice(0, arrStart) + `"${id}"` + text.slice(arrEnd)
    const needsComma = origInner[at] !== ','
    const hasTrailingComment = /\/\//.test(origInner.slice(at + 1))
    const sep = hasTrailingComment ? '\n\t\t' : ' '
    const inserted = needsComma
      ? origInner.slice(0, at + 1) + ',' + origInner.slice(at + 1) + `${sep}"${id}"`
      : origInner + `${sep}"${id}"`
    return text.slice(0, arrStart) + inserted + text.slice(arrEnd)
  }
  const body = text.trim() ? text : '{\n}\n'
  const end = maskComments(body).lastIndexOf('}')
  if (end < 0) return `{\n\t"enable-proposed-api": ["${id}"]\n}\n`
  const before = body.slice(0, end).replace(/\s*$/, '')
  // The comma goes right after the last value, not after a comment that may follow it
  const at = lastToken(before)
  const needsComma = at >= 0 && before[at] !== '{' && before[at] !== ','
  const head = needsComma ? before.slice(0, at + 1) + ',' + before.slice(at + 1) : before
  return head + `\n\t"enable-proposed-api": ["${id}"]\n` + body.slice(end)
}

/**
 * Where the last character of JSON-with-comments text is that isn't whitespace or inside a comment (-1 when
 * none). Strings are skipped whole, so "http://x" isn't taken for a comment.
 * @param {string} s
 * @returns {number}
 */
function lastToken(s) {
  let last = -1
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '"') {
      i++
      while (i < s.length && s[i] !== '"') i += s[i] === '\\' ? 2 : 1
      last = i
    } else if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++
    } else if (c === '/' && s[i + 1] === '*') {
      const close = s.indexOf('*/', i + 2)
      i = close < 0 ? s.length : close + 1
    } else if (!/\s/.test(c)) last = i
  }
  return last
}
