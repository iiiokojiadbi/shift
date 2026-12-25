// Run from a source checkout with all writers stopped. This file is not part of a host package.
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseSettings } from '../core/src/project/settings'

function read(file: string) {
  const info = lstatSync(file)
  if (!info.isFile() || info.nlink !== 1 || realpathSync(file) !== file) throw Error('Use independent regular files without aliases.')
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file))
}

// Keep comments and line endings. Only an explicit empty dirs list proves that
// the previous reader did not manage any document roots.
export function convertedSettings(text: string) {
  const previous = Bun.TOML.parse(text) as { schema_version?: number; docs?: { dirs?: unknown; shadow?: unknown; sources?: unknown } }
  const docs = previous.docs
  if (previous.schema_version !== 3 || !docs || docs.sources !== undefined) throw Error('Expected schema 3 settings prepared with 0.86.0.')
  if (!Array.isArray(docs.dirs) || docs.dirs.length)
    throw Error('Finish document conversion with 0.86.0 first. Keep private roots private.')
  const sources = docs.shadow ?? []
  if (!Array.isArray(sources) || sources.some(item => typeof item !== 'string' || /[\p{Cc}"\\]/u.test(item)))
    throw Error('Check the previous Shadow Docs selection.')
  let table = ''
  const next = text.replace(/^[^\r\n]+/gm, line => {
    const header = /^\s*\[([^\]]+)\]/.exec(line)
    if (header) table = header[1]!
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

export async function transition(args: string[]) {
  const [action, directory, revision, backup] = args
  if (!directory || !(action === 'preview' ? args.length === 2 : (action === 'apply' || action === 'rollback') && args.length === 4))
    throw Error('Use preview PROJECT, apply PROJECT REVISION BACKUP or rollback PROJECT REVISION BACKUP.')
  const root = realpathSync(directory)
  const settings = join(root, '.shift', 'settings.toml')
  const current = read(settings)
  const copy = backup && join(realpathSync(dirname(resolve(backup))), basename(backup))
  if (copy) {
    const rel = relative(root, realpathSync(dirname(copy)))
    if (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) throw Error('Choose a private backup outside the project.')
  }
  const before = action === 'rollback' ? read(copy!) : current
  const { next, enabled, sources } = convertedSettings(before)
  const token = createHash('sha256')
    .update(JSON.stringify([root, before, next]))
    .digest('hex')
  if (action === 'preview') return { revision: token, enabled, sources, changes: ['.shift/settings.toml'] }
  if (revision !== token || current !== (action === 'rollback' ? next : before)) throw Error('Settings changed. Review a fresh preview.')
  if (action === 'apply') writeFileSync(copy!, before, { flag: 'wx', mode: 0o600, flush: true })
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
  return { action, backup: copy }
}

if (import.meta.main) console.log(JSON.stringify(await transition(process.argv.slice(2)), null, 2))
