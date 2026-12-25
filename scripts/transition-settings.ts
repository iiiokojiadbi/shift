// Run from a source checkout with all writers stopped. This file is not part of a host package.
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { normalize } from '../core/src/paths'
import { parseSettings } from '../core/src/project/settings'
import { dataPath, openStore, requireCleanTarget } from '../storage/sqlite.mjs'
import { checkRegistration, fileRecords, transitionProof } from './transition-records.mjs'

function read(file: string) {
  const info = lstatSync(file)
  if (!info.isFile() || info.nlink !== 1 || realpathSync(file) !== file) throw Error('Use independent regular files without aliases.')
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file))
}

// Only replace exact stock guidance from the last file-backed release.
const comments = new Map([
  ['# Shift: true allows the project to commit Shift records. false keeps them private using the local Git exclude file.', ''],
  [
    '# Shift: List of project-relative directories or individual Markdown files to map and maintain. [] selects Native unless shadow is set. A nonempty list selects Managed.',
    '',
  ],
  [
    '# Shift: Shadow Docs roots. Set dirs = [] before selecting .md, .mdx or .txt files or directories here. No markup or automatic edits.',
    '# Shift: Folders or individual files for Shadow Docs. Use [] to skip automatic document discovery.',
  ],
  [
    '# Shift: true checks existing contents lists in Shadow Docs and maintains them in Managed. false disables both.',
    '# Shift: Check existing contents lists against headings without editing the document.',
  ],
  ['# Shift: Project-relative path to the user Markdown file. Unset uses the project record store.', ''],
  ['# Shift: Project-relative path to the glossary Markdown file. Unset uses the project record store.', ''],
  ['# owner = ".shift/USER.md"', ''],
  ['# glossary = ".shift/GLOSSARY.md"', ''],
])

function trailingComment(line: string) {
  // A project path may contain a literal #.
  return line.match(/^(?:(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^"'#])*)(#.*)$/)?.[1] ?? ''
}

// Keep comments and line endings. Only an explicit empty dirs list proves that
// the previous reader did not manage any document roots.
export function convertedSettings(text: string) {
  const previous = Bun.TOML.parse(text) as {
    schema_version?: number
    commit?: boolean
    files?: { owner?: string; glossary?: string }
    docs?: { exclude?: string[]; dirs?: unknown; shadow?: unknown; sources?: unknown }
  }
  const docs = previous.docs
  if (previous.schema_version !== 3 || !docs || docs.sources !== undefined) throw Error('Expected schema 3 settings prepared with 0.86.0.')
  if (!Array.isArray(docs.dirs) || docs.dirs.length)
    throw Error('Finish document conversion with 0.86.0 first. Keep private roots private.')
  const sources = docs.shadow ?? []
  if (!Array.isArray(sources) || sources.some(item => typeof item !== 'string' || /[\p{Cc}"\\]/u.test(item)))
    throw Error('Check the previous Shadow Docs selection.')
  if (previous.commit !== undefined && typeof previous.commit !== 'boolean') throw Error('Check the previous commit setting.')
  const retired = [previous.files?.owner, previous.files?.glossary]
    .filter((v): v is string => v !== undefined)
    .map(path => {
      if (typeof path !== 'string' || !path || path.startsWith('/') || path.split('/').includes('..') || /["\\*?\p{Cc}]/u.test(path))
        throw Error('Check the previous record locations.')
      return normalize(path)!
    })
    .filter(path => !path.startsWith('.shift/'))
  const exclusions = Array.from(new Set([...(docs.exclude ?? []), ...retired]))
  const excludeLine = 'exclude = ' + JSON.stringify(exclusions)
  let table = ''
  const next = text.replace(/^[^\r\n]+/gm, line => {
    const replacement = comments.get(line)
    if (replacement !== undefined) return replacement
    const header = /^\s*\[([^\]]+)\]/.exec(line)
    if (header) {
      table = header[1]!
      if (table === 'docs' && retired.length && !docs.exclude) return line + (text.includes('\r\n') ? '\r\n' : '\n') + excludeLine
    }
    if (table === 'docs' && retired.length && /^\s*exclude\s*=/.test(line))
      return [excludeLine, trailingComment(line)].filter(Boolean).join(' ')
    if ((!table && /^\s*commit\s*=/.test(line)) || (table === 'files' && /^\s*(owner|glossary)\s*=/.test(line)))
      return trailingComment(line)
    if (!table) return line.replace(/^(\s*schema_version\s*=\s*)3(?=\s*(?:#|$))/, (_, prefix) => prefix + '4')
    if (table !== 'docs') return line
    if (/^\s*dirs\s*=/.test(line)) {
      const comment = line.slice(line.indexOf(']') + 1)
      return (docs.shadow === undefined ? 'sources = []' : '') + comment
    }
    return line.replace(/^(\s*)shadow(?=\s*=)/, '$1sources')
  })
  const parsed = parseSettings(next)
  if (typeof parsed === 'string') throw Error(parsed)
  if (!parsed.set.has('docs.sources') || JSON.stringify(parsed.settings.docs.sources) !== JSON.stringify(sources))
    throw Error('Normalize the source list with 0.86.0 before conversion.')
  return { next, enabled: parsed.settings.enabled, sources }
}

const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function archiveDigest(path: string) {
  requireCleanTarget(path)
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return 'empty'
  if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path) throw Error('Expected an independent archive.')
  return digest(readFileSync(path))
}

function inspectArchive(path: string) {
  const db = openStore(path, true, { create: false, recover: false })
  try {
    db.verify()
    return { format: db.get('meta:format'), receipt: db.get('meta:transition') }
  } finally {
    db.close()
  }
}

function sourcesAt(dir: string, settings: string) {
  const folder = join(dir, 'knowledge')
  const info = lstatSync(folder, { throwIfNoEntry: false })
  if (info && !info.isDirectory()) throw Error('Expected an independent knowledge directory.')
  return fileRecords(dir, settings, info ? readdirSync(folder) : [])
}

export async function transition(args: string[]) {
  const [action, directory, revision, backup] = args
  const preview = action === 'preview'
  if (!directory || !(preview ? [2, 5].includes(args.length) : (action === 'apply' || action === 'rollback') && args.length === 4))
    throw Error('Use preview PROJECT [EXPORT PLAN_REVISION DIGEST], apply PROJECT REVISION BACKUP or rollback PROJECT REVISION BACKUP.')
  const root = realpathSync(directory)
  const settings = join(root, '.shift', 'settings.toml')
  const current = read(settings)
  const copy = !preview && backup ? join(realpathSync(dirname(resolve(backup))), basename(backup)) : undefined
  if (copy) {
    const rel = relative(root, realpathSync(dirname(copy)))
    if (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) throw Error('Choose a private backup outside the project.')
  }
  const before = action === 'rollback' ? read(copy!) : current
  const { next, enabled, sources } = convertedSettings(before)
  const dir = dirname(settings)
  const path = dataPath(join(dir, 'history.db'))
  const token = (source: string, selected: string) =>
    [source, selected, digest(JSON.stringify([root, before, next, source, selected]))].join('.')
  if (preview) {
    checkRegistration(dir)
    const source = archiveDigest(path)
    if (source !== 'empty' && inspectArchive(path).format !== 'shift-sqlite-v1')
      throw Error('The original archive has already been replaced. Use the saved settings revision or restore the stopped snapshot first.')
    const inputs = sourcesAt(dir, before)
    const [, , output, plan, expected] = args
    let selected = 'empty'
    if (args.length === 5) {
      if (!output || !plan || !expected) throw Error('Pass the approved export, plan revision and digest together.')
      const candidate = resolve(output)
      selected = archiveDigest(candidate)
      if (selected === 'empty') throw Error('Choose the approved export file.')
      if (selected !== expected) throw Error('The verified export changed. Check the digest from the original export command.')
      const { format, receipt } = inspectArchive(candidate)
      if (format !== 'shift-sqlite-v2' || receipt?.proof !== transitionProof(dir, before, inputs, source) || receipt.plan !== plan)
        throw Error('Choose the verified export and matching plan revision for this project and original archive.')
    } else if (source !== 'empty' || inputs.length)
      throw Error('Export working records first. Pass the approved export file and plan revision to preview.')
    return { revision: token(source, selected), enabled, sources, changes: ['.shift/settings.toml'] }
  }

  // The selected digest comes from the saved preview, never from the file being installed.
  const [source, selected] = revision!.split('.')
  if (!source || !selected || revision !== token(source, selected) || current !== (action === 'rollback' ? next : before))
    throw Error('Settings changed or revision is invalid. Check the original snapshot and the saved settings preview.')
  if (action === 'apply') {
    checkRegistration(dir)
    const inputs = sourcesAt(dir, before)
    if (archiveDigest(path) !== selected) throw Error('Install the exact verified export selected in the settings preview.')
    if (selected !== 'empty') {
      const { format, receipt } = inspectArchive(path)
      if (format !== 'shift-sqlite-v2' || receipt?.proof !== transitionProof(dir, before, inputs, source))
        throw Error('Check the verified export against current settings and sources.')
    } else if (inputs.length || source !== 'empty') throw Error('Export working records first.')
    writeFileSync(copy!, before, { flag: 'wx', mode: 0o600, flush: true })
  }
  const temporary = settings + '.' + randomUUID()
  writeFileSync(temporary, action === 'rollback' ? before : next, { mode: 0o600, flag: 'wx', flush: true })
  try {
    if (read(settings) !== current) throw Error('Settings changed. Review a fresh preview.')
    chmodSync(temporary, lstatSync(settings).mode & 0o777)
    renameSync(temporary, settings)
  } catch (error) {
    unlinkSync(temporary)
    throw error
  }
  if (action === 'rollback')
    return {
      action,
      backup: copy,
      settingsRestored: true,
      archiveRestored: false,
      warning:
        'Only settings were restored. Keep clients stopped. Preserve any new work and restore the matching original archive, backup configuration and clients before reopening the project.',
    }
  return { action, backup: copy }
}

if (import.meta.main) console.log(JSON.stringify(await transition(process.argv.slice(2)), null, 2))
