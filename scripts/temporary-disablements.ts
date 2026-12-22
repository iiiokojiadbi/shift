import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse, type ParserPlugin } from '@babel/parser'
import { parse as parseCSS } from 'postcss'

// Grep narrows the search. A standalone example in a template literal is not a comment.
function markers(file: string, source: string) {
  const lines = source.split(/\r\n?|\n/)
  const found: string[] = []
  function comment(line: number, column: number) {
    const text = lines[line - 1]
    if (text && text.search(/\S/) === column && /^\/[/*]\s*TEMP-DISABLED\(/.test(text.slice(column))) found.push(`${file}:${line}:${text}`)
  }
  if (file.endsWith('.css')) {
    parseCSS(source).walkComments(node => {
      const start = node.source?.start
      if (start) comment(start.line, start.column - 1)
    })
  } else {
    const plugins: ParserPlugin[] = []
    if (/\.[cm]?tsx?$/.test(file)) plugins.push('typescript')
    if (file.endsWith('x')) plugins.push('jsx')
    for (const node of parse(source, { sourceType: 'unambiguous', plugins }).comments ?? []) {
      if (node.loc) comment(node.loc.start.line, node.loc.start.column)
    }
  }
  return found
}

// Only a dry run can package new, untracked source modules.
export function temporaryDisablements(root: string, revision?: string) {
  const pattern = '^[[:blank:]]*/[/*][[:blank:]]*TEMP-DISABLED[(]'
  const files = ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs', '*.css']
  const args = ['grep', '--no-color', '-lzI', '-E', '-e', pattern, revision ?? '--untracked', '--', ...files]
  const { status, stdout, stderr } = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (status === 1 && !stderr) return
  if (status !== 0) return `Could not check TEMP-DISABLED markers. Review them manually. ${stderr?.trim() ?? ''}`.trimEnd()
  const matches: string[] = []
  for (const name of stdout.split('\0')) {
    if (!name) continue
    const file = revision ? name.slice(revision.length + 1) : name
    try {
      const source = revision
        ? execFileSync('git', ['cat-file', 'blob', name], { cwd: root, encoding: 'utf8' })
        : readFileSync(join(root, file), 'utf8')
      matches.push(...markers(file, source))
    } catch {
      matches.push(`${file}: could not read or parse the source. Review TEMP-DISABLED markers manually.`)
    }
  }
  if (matches.length) return `Review temporarily disabled code against its cases (${revision ?? 'working tree'}):\n${matches.join('\n')}`
}
