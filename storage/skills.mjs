// Project evidence stores identities. Only the local owner catalog maps them to installed files.
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { physical } from './documents/files.mjs'
import { contentID } from './records.mjs'
import { openStore } from './sqlite.mjs'

const identity = file => contentID(realpathSync(file))
export function availableSkills(entries) {
  const result = new Map()
  for (const entry of entries) {
    const { file, name, scope } = entry
    if (
      !['global', 'project'].includes(scope) ||
      typeof name !== 'string' ||
      !name.trim() ||
      /[\p{Cc}]/u.test(name) ||
      typeof file !== 'string' ||
      !isAbsolute(file) ||
      !file.endsWith('.md')
    )
      continue
    try {
      const resolved = realpathSync(file)
      const key = identity(resolved)
      const info = lstatSync(resolved)
      if (!info.isFile() || info.nlink !== 1) continue
      const prior = result.get(key)
      if (prior && prior.scope !== scope) prior.scope = 'project'
      else if (!prior) result.set(key, { file: resolved, key, scope, name })
    } catch {
      // Ignore broken or inaccessible client entries.
    }
  }
  return [...result.values()]
}

export function skillFile(path, skills) {
  const [, key, ...parts] = path.split('/')
  const row = skills?.find(item => item.key === key)
  if (!row || identity(row.file) !== key) throw Error('Skill unavailable.')
  const relative = parts.join('/')
  const file = realpathSync(row.file)
  if (relative === 'SKILL.md') return file
  if (basename(file) !== 'SKILL.md' || !parts.length || parts.some(name => name.startsWith('.')))
    throw Error('Choose a file within the selected skill.')
  return physical(dirname(file), relative, false)
}

function globalDatabase(create = false) {
  const state = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
  if (!isAbsolute(state)) throw Error('Expected an absolute state directory.')
  const root = join(state, 'shift', 'skills')
  if (create) mkdirSync(root, { recursive: true, mode: 0o700 })
  const info = lstatSync(root, { throwIfNoEntry: false })
  if (info && !info.isDirectory()) throw Error('Expected a private skills directory.')
  return join(root, '.shift', 'history.db')
}

// This catalog is private to the owner. Agent lookups use only the files
// supplied by the host on this call. The workspace never accepts a path.
function catalogFile(create = false) {
  return join(dirname(dirname(globalDatabase(create))), 'installations.db')
}

export function rememberSkills(entries, paths) {
  let db
  try {
    const confirmed = availableSkills(entries).filter(
      skill => skill.scope === 'global' && paths.some(path => path.startsWith(prefix(skill))),
    )
    if (!confirmed.length) return
    db = openStore(catalogFile(true), false, { busyTimeout: 150 })
    db.transactionSync(() => {
      for (const { key, file, name } of confirmed) {
        const previous = db.get(key)
        const label =
          name === 'selected' ? previous?.name || (basename(file) === 'SKILL.md' ? basename(dirname(file)) : basename(file, '.md')) : name
        if (label && !/[\\/:\p{Cc}]/u.test(label) && (previous?.file !== file || previous?.name !== label))
          db.putSync(key, { name: label, file })
      }
    })
  } finally {
    db?.close()
  }
}

export async function ownerSkills(call) {
  const file = catalogFile()
  if (!lstatSync(file, { throwIfNoEntry: false })) return { skills: [], index: [] }
  const db = openStore(file, true)
  let rows
  try {
    rows = db.read(() => Array.from(db.getRange()))
  } finally {
    db.close()
  }
  const entries = rows.flatMap(({ key, value }) => {
    const [skill] = availableSkills([{ ...value, scope: 'global' }])
    return skill?.key === key ? [skill] : []
  })
  return skillView(entries, call)
}

const prefix = skill => '@skills/' + skill.key + '/'
const belongs = (item, skill) => item.paths.length > 0 && item.paths.every(path => path.startsWith(prefix(skill)))
export async function skillView(entries, call) {
  const skills = availableSkills(entries)
  const shared = skills.filter(s => s.scope === 'global')
  if (!shared.length) return { skills, index: [] }
  const db = globalDatabase()
  if (!lstatSync(db, { throwIfNoEntry: false })) return { skills, index: [] }
  const index = await call(db, { action: 'annotation-index' })
  return { skills, index: index.filter(row => shared.some(skill => belongs(row, skill))).map(row => ({ ...row, id: 'G' + row.id })) }
}

// The project reader checks access to every path before asking for text.
// Reconfirm file identity and the selected global revisions on this request.
export async function skillReport({ skills, selected, projection, match }, call) {
  if (!['full', 'summary', 'graph'].includes(projection)) throw Error('Choose a skill view.')
  const view = await skillView(skills, call)
  const revisions = new Map(view.index.map(row => [row.id, row.revision]))
  const subset = selected.map(({ id, revision }) => {
    if (!revisions.has(id) || revisions.get(id) !== revision) throw Error('Skill annotation changed.')
    return { id: id.slice(1), revision }
  })
  const notes = await call(globalDatabase(), {
    action: 'annotation-report',
    settings: null,
    selected: subset,
    skills: view.skills,
    projection,
    match,
  })
  return notes.map(row => ({ ...row, id: 'G' + row.id }))
}

// Publishing a global addition is a separate, explicit owner operation.
// It accepts no project paths, case references, or imported working records.
export async function globalNote(file, input, revision, call) {
  const [skill] = availableSkills([{ file, name: 'selected', scope: 'global' }])
  if (!skill) throw Error('Choose the installed skill Markdown file.')
  const view = await skillView([skill], call)
  if (!input) {
    if (revision) throw Error('Supply the same input with the preview revision.')
    const notes = view.index.length ? await skillReport({ skills: [skill], selected: view.index, projection: 'full' }, call) : []
    rememberSkills([skill], [prefix(skill)])
    return notes
  }
  const { id = 'new', text, places = [{}], previous, remove = false, ...rest } = input
  if (Object.keys(rest).length || !Array.isArray(places) || !places.length || typeof remove !== 'boolean')
    throw Error('Supply one skill annotation.')
  if (
    !remove &&
    (typeof text !== 'string' ||
      !text.trim() ||
      /(?:\b[A-Z][A-Z0-9]*-\d+\b|\.shift\/|file:\/\/|(?:^|\s)(?:\/|~\/|[a-z]:\\)|<letter\b)/m.test(text))
  )
    throw Error('Keep project data out of global skill notes.')
  const old = view.index.find(row => row.id === id)
  if (id !== 'new' && (!old || !previous || previous !== old.revision)) throw Error('Reread this skill annotation before editing.')
  if (id === 'new' && (remove || previous !== undefined)) throw Error('Choose an existing global annotation.')
  if (old && input.places !== undefined && !remove) throw Error('Edit the text alone or remove this note and prepare a new selection.')
  const db = globalDatabase(true)
  mkdirSync(dirname(db), { recursive: true, mode: 0o700 })
  const fields = {
    id: old ? id.slice(1) : 'new',
    previous,
    origin: 'CLI',
    settings: null,
    skills: [skill],
    remove,
    replacement: remove ? undefined : text,
    detach: [],
    places:
      remove || old
        ? []
        : places.map(({ file = 'SKILL.md', ...where }) => {
            if (
              typeof file !== 'string' ||
              Object.keys(where).some(key => !['lines', 'symbol', 'section', 'pointer', 'claim', 'routeOnly'].includes(key))
            )
              throw Error('Use a skill-relative file and selector.')
            const path = prefix(skill) + file
            if (!skillFile(path, [skill])) throw Error('Missing skill file.')
            return { ...where, path }
          }),
  }
  const action = revision ? 'annotation-save' : 'annotation-preview'
  const result = await call(db, { action, ...fields, revision })
  if (revision && !remove) {
    try {
      rememberSkills([skill], [prefix(skill)])
    } catch {
      /* A saved note must retain its successful receipt. */
    }
  }
  return { ...result, id: result.id === 'new' ? 'new' : 'G' + result.id, ...(remove && !revision && { revision: previous }) }
}
