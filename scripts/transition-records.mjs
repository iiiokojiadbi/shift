// Offline reader for the last file-backed release. Never open its archive for writing.
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isInside, normalize } from '../core/src/paths.ts'
import { agentName, knowledgeFile } from '../core/src/records/names.ts'
import { configuration } from '../storage/backup/data.mjs'
import { contentID } from '../storage/records.mjs'

const fixed = new Map([
  ['board.md', 'board'],
  ['OWNER.md', 'decisions'],
  ['SHIFT.md', 'map'],
  ['GLOSSARY.md', 'glossary'],
  ['letter.md', 'letter'],
])
const session = /^session\/([a-f0-9]{64})\/letter\.md$/
function canonical(file) {
  const name = fixed.get(file)
  if (name) return name
  const letter = session.exec(file)
  if (letter) return 'letter:' + letter[1]
  if (knowledgeFile(agentName(file)) === file) return agentName(file)
  throw Error('Unrecognized working record: ' + file)
}

// A copied backup-id belongs to the original physical directory. Never adopt or remove it here.
export function checkRegistration(dir) {
  if (!lstatSync(join(dir, 'backup-id'), { throwIfNoEntry: false })) return
  try {
    if (!configuration(dir)) throw Error('Inactive registration')
  } catch {
    throw Error(
      'Check the original private Git registration. For a rehearsal at a new path, set aside only the copied .shift/backup-id outside the copy. Never remove the original registration.',
    )
  }
}

export function transitionProof(dir, settings, inputs, archive) {
  return contentID(JSON.stringify([dir, settings, inputs, archive]))
}

export function previousArchive(db) {
  if (!db) return { working: new Map(), proof: () => undefined, links: () => [] }
  if (db.get('meta:format') !== 'shift-sqlite-v1') throw Error('Expected a 0.86.0 archive.')
  const working = new Map()
  for (const { key, value } of db.getRange({ start: 'working:', end: 'working;' })) {
    const [file, item] = value
    if (key !== 'working:' + contentID(file)) throw Error('Damaged working record.')
    working.set(file, item)
  }
  return {
    working,
    proof: key => db.get(key),
    setProof: (key, value) => db.putSync(key, value),
    links: () => db.get('meta:knowledge-links') ?? [],
    setLinks: rows => db.putSync('meta:knowledge-links', rows),
    next(name) {
      const key = 'sequence:' + name
      const next = (db.get(key) ?? 0n) + 1n
      db.putSync(key, next)
      return next
    },
  }
}

export function fileRecords(dir, settings, knowledge) {
  const root = dirname(dir)
  const { files = {}, commit } = Bun.TOML.parse(settings)
  const inputs = []
  const protectedPaths = new Set((files.always ?? []).map(path => normalize(path)?.toLowerCase()))
  const privateTargets = new Set()
  for (const path of files.always ?? []) {
    if (!isInside(path)) throw Error('Check private record locations.')
    try {
      privateTargets.add(realpathSync(join(root, path)))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  if (files.shift) throw Error('Finish moving map rules with 0.86.0 first.')
  if (files.owner && files.glossary && normalize(files.owner)?.toLowerCase() === normalize(files.glossary)?.toLowerCase())
    throw Error('Resolve overlapping decision and glossary sources.')

  function read(key, relative, explicit = false) {
    if (
      typeof relative !== 'string' ||
      /[\\:\p{Cc}]/u.test(relative) ||
      !isInside(relative) ||
      !normalize(relative) ||
      relative.split('/').includes('..')
    )
      throw Error('Check record location.')
    const local = normalize(relative)
    const lower = local.toLowerCase()
    const internal = lower.split('/').includes('.shift')
    const ownPath = key === 'OWNER.md' ? ['.shift/owner.md', '.shift/user.md'] : ['.shift/glossary.md']
    if ((explicit && internal && !ownPath.includes(lower)) || lower.split('/').includes('.git') || protectedPaths.has(lower))
      throw Error('Resolve private record source: ' + relative)
    const path = join(root, local)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) {
      if (explicit && key === 'GLOSSARY.md' && local === 'GLOSSARY.md') {
        inputs.push({ key, relative, absent: true })
        return
      }
      if (explicit) throw Error('Missing configured source: ' + relative)
      return
    }
    if (privateTargets.has(path)) throw Error('Resolve private record source: ' + relative)
    if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path) throw Error('Expected independent file: ' + relative)
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path))
    inputs.push({ key, relative, text, explicit })
  }
  for (const [key, other, option] of [
    ['board.md', 'BOARD.md'],
    ['OWNER.md', 'USER.md', 'owner'],
    ['GLOSSARY.md', null, 'glossary'],
    ['SHIFT.md'],
    ['letter.md'],
  ]) {
    const selected = option && files[option]
    if (selected) read(key, selected, true)
    else {
      read(key, '.shift/' + key)
      if (
        other &&
        !inputs.some(
          row => row.key === key && row.relative.toLowerCase() === ('.shift/' + other).toLowerCase() && process.platform === 'win32',
        )
      )
        read(key, '.shift/' + other)
    }
  }
  for (const file of knowledge) if (file.endsWith('.md')) read('knowledge/' + file, '.shift/knowledge/' + file)
  if (commit && !inputs.some(row => row.key === 'board.md')) throw Error('Check the file-backed board before exporting.')
  return inputs
}

export function importRecords(store, inputs, write, settings) {
  const added = []
  const { commit } = Bun.TOML.parse(settings)
  if (commit) {
    const active = new Set(inputs.filter(row => !row.absent).map(row => row.key))
    for (const key of store.working.keys())
      if (!active.has(key)) throw Error('Reconcile inactive file-backed records before migration: ' + key)
  }
  for (const { key, relative, text, absent } of inputs) {
    const prior = store.working.get(key)
    if (absent && !prior) continue
    if (prior && prior.text !== text) throw Error('Reconcile conflicting loose records before migration: ' + relative)

    if (!prior) {
      const revision = write ? 'r-' + store.next('working').toString(16).padStart(16, '0') : ''
      store.working.set(key, { revision, text })
      added.push(relative)
    }
    if (write && (!prior || commit) && key.startsWith('knowledge/mechanism')) {
      const { revision } = store.working.get(key)
      const id = 'meta:mechanism:' + contentID(key)
      const proof = store.proof(id)
      if (proof?.revision === '' && proof.record === contentID(text)) store.setProof(id, { ...proof, revision })
    }
  }
  return added
}

// Keep the original snapshot texts and their digests. Never merge two retired topics
// that would have the same name under the new authoring rules.
function snapshotKey(file) {
  if (file === 'settings.toml') return 'settings'
  if (fixed.has(file) || file.startsWith('knowledge/')) {
    if (fixed.has(file) || knowledgeFile(agentName(file))) return canonical(file)
  }
  return file
}

export function publishRecords(db, store, settings) {
  const { files = {} } = Bun.TOML.parse(settings)
  const channels = new Map()
  const previousKeys = Array.from(db.getKeys({ start: 'working:', end: 'working;' }))
  for (const key of previousKeys) db.removeSync(key)
  for (const [file, item] of store.working) {
    const name = canonical(file)
    const key = 'record:' + name
    if (db.get(key) !== undefined) throw Error('Duplicate record: ' + name)
    db.putSync(key, item)
    if (name.startsWith('mechanism:')) {
      const from = 'meta:mechanism:' + contentID(file)
      const to = 'meta:mechanism:' + contentID(name)
      if (db.get(to) !== undefined) throw Error('Conflicting mechanism confirmation: ' + name)
      const proof = db.get(from)
      if (proof) {
        db.putSync(to, proof)
        db.removeSync(from)
      }
    }
    if (session.test(file)) {
      const from = contentID(file),
        to = contentID(name)
      channels.set(from, to)
      const proof = db.get('meta:letter:' + from)
      if (proof) {
        db.putSync('meta:letter:' + to, proof)
        db.removeSync('meta:letter:' + from)
      }
    }
  }
  const snapshots = Array.from(db.getRange({ start: 'shifts:', end: 'shifts;' }))
  for (const { key, value } of snapshots) {
    const names = new Set()
    value.files = value.files.map(([file, hash]) => {
      const name = snapshotKey(file)
      if (names.has(name)) throw Error('Conflicting snapshot names: ' + key)
      names.add(name)
      return [name, hash]
    })
    const source = value.letterSource
    if (source && channels.has(source.channel)) source.channel = channels.get(source.channel)
    db.putSync(key, value)
  }
  const glossary = path =>
    path === '.shift/GLOSSARY.md' || path === normalize(files.glossary ?? '.shift/GLOSSARY.md') ? '.shift/glossary' : path
  const sources = db.get('meta:sources')
  if (sources) {
    const ids = new Set()
    for (const row of sources) {
      const path = glossary(row.path)
      if (path !== row.path) {
        row.path = path
        row.id = contentID(JSON.stringify([path, row.section]))
      }
      if (ids.has(row.id)) throw Error('Reconcile conflicting glossary checks before export.')
      ids.add(row.id)
    }
    db.putSync('meta:sources', sources)
  }
  const marks = db.get('meta:annotations')
  if (marks) {
    for (const row of marks.rows) for (const place of row.places) place.target.path = glossary(place.target.path)
    db.putSync('meta:annotations', marks)
  }
  db.putSync('meta:format', 'shift-sqlite-v2')
}
