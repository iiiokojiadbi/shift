// Offline only. Export a separate database so a failed transition cannot alter its input.
import { randomUUID } from 'node:crypto'
import { linkSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { codeBlocks, frontmatter, headings } from '../core/src/markdown.ts'
import { normalize } from '../core/src/paths.ts'
import { checkNewKnowledge } from '../core/src/records/authoring.ts'
import { agentName, knowledgeFile } from '../core/src/records/names.ts'
import { checkKnowledge } from '../core/src/records/validation.ts'
import { contentID } from '../storage/records.mjs'
import { dataPath, requireCleanTarget } from '../storage/sqlite.mjs'
import { openStore } from '../storage/store.mjs'
import { checkRegistration, fileRecords, importRecords, previousArchive, publishRecords, transitionProof } from './transition-records.mjs'

const kinds = new Set(['traps', 'facts', 'lessons'])
const legacy = /^knowledge\/(traps|facts|lessons)(?=-|\.md$)/
const bare = /^knowledge\/(runbook|experience|mechanism)\.md$/
const oldKind = (name, text) => legacy.test(name) || bare.test(name) || kinds.has(frontmatter(text).get('kind'))
const mechanism = file => 'meta:mechanism:' + contentID(file)
const key = path => 'address:' + contentID(path)
const exists = path => lstatSync(path, { throwIfNoEntry: false })
const list = path => {
  const info = exists(path)
  if (!info) return []
  if (!info.isDirectory()) throw Error('Expected an independent directory: ' + path)
  return readdirSync(path)
}

// Only rename a single field per entry. Leave examples and comments byte-for-byte intact.
function experience(text) {
  const lines = text.split('\n')
  const { inside, unclosed } = codeBlocks(lines, true)
  if (unclosed || frontmatter(text).get('kind') !== 'traps') return
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === '---')
  const fields = lines.slice(0, end).filter(line => /^\s*kind\s*:/.test(line))
  if (fields.length !== 1 || !/^kind:[ \t]*traps\s*$/.test(fields[0])) return
  const index = lines.indexOf(fields[0])
  lines[index] = lines[index].replace('traps', 'experience')
  let comment = false,
    entry = false,
    found = false
  for (const [i, line] of lines.entries()) {
    if (inside.has(i)) continue
    if (!comment && /^#{1,3}\s/.test(line)) {
      if (entry && !found) return
      entry = /^###\s/.test(line)
      found = false
    }
    if (!comment && /^\*\*Cause\.\*\*(?=\s|$)/.test(line)) {
      if (!entry || found) return
      lines[i] = line.replace('**Cause.**', '**Why.**')
      found = true
    }
    for (const m of line.matchAll(/<!--|-->/g)) comment = m[0] === '<!--'
  }
  if (comment || (entry && !found)) return
  return lines.join('\n')
}

function planRecords(store, choices, dir, settings) {
  if (!choices || typeof choices !== 'object' || Array.isArray(choices)) throw Error('Supply a JSON object keyed by working file.')
  const queue = store.proof('backup:queue')
  if (queue && (queue.gap || queue.rows.length)) throw Error('Finish the private backup queue with 0.86.0 first.')
  const working = new Map(store.working.entries())
  const config = Bun.TOML.parse(settings)
  const files = config.files ?? {}
  const protectedPaths = new Set(
    [...(files.always ?? []), files.owner, files.glossary, files.shift]
      .filter(Boolean)
      .map(path => (normalize(path) ?? path).toLowerCase()),
  )
  const inactive = file => protectedPaths.has('.shift/' + file.toLowerCase())

  const paths = new Set(
    [...working.keys(), ...list(join(dir, 'knowledge')).map(file => 'knowledge/' + file)].map(file => file.toLowerCase()),
  )
  // Inactive references still own their targets. Never reconnect them to unrelated text.
  const reserved = new Set()
  const missing = new Set()
  const reserve = path => {
    reserved.add(path.toLowerCase())
    if (!path.startsWith('.shift/knowledge/')) return
    const file = path.slice(7)
    if (!working.has(file) && !knowledgeFile(agentName(file))) missing.add(file)
  }
  for (const row of store.links()) {
    reserve(row.file)
    reserve(row.document)
  }
  for (const row of store.proof('meta:sources') ?? []) reserve(row.path)
  for (const row of store.proof('meta:annotations')?.rows ?? []) for (const place of row.places) reserve(place.target.path)
  const moves = []
  const review = []
  for (const file of missing) working.set(file, null)
  const unused = new Set(Object.keys(choices))
  // The unscoped letter used to seed every new chat. Keep its original only in the stopped snapshot.
  if (store.working.has('letter.md')) {
    const choice = choices['letter.md']
    if (choice?.keep !== 'backup' || Object.keys(choice).length !== 1)
      review.push({
        file: 'letter.md',
        reason:
          'Shared letter. Review it privately and preserve the original snapshot. To exclude it from new chats, add "letter.md":{"keep":"backup"} to the plan.',
      })
    unused.delete('letter.md')
    store.working.delete('letter.md')
  }
  for (const [file, record] of working) {
    if (!file.startsWith('knowledge/')) continue
    if (record && !oldKind(file, record.text) && !inactive(file)) {
      if (!knowledgeFile(agentName(file)) || checkKnowledge({ name: file.slice(10), text: record.text }))
        throw Error('Reconcile unsupported record with 0.86.0 first: ' + file)
      continue
    }
    if (inactive(file)) {
      review.push({ file, reason: 'Reconcile an inactive record with its configured file before migration.' })
      continue
    }
    const choice = Object.hasOwn(choices, file) ? choices[file] : {}
    unused.delete(file)
    if (
      !choice ||
      typeof choice !== 'object' ||
      Array.isArray(choice) ||
      Object.keys(choice).some(field => !['name', 'text'].includes(field))
    )
      throw Error('Invalid selection for ' + file)
    if (!record && (choice.name === undefined || choice.text !== undefined)) {
      review.push({ file, reason: 'Choose only a new name for references to this missing record. No record will be created.' })
      continue
    }
    const kind = bare.exec(file)?.[1] ?? 'experience'
    const suggested = file.replace(legacy, 'knowledge/experience')
    const name = choice.name === undefined ? agentName(suggested) : choice.name
    const target = typeof name === 'string' && knowledgeFile(name)
    if (
      !target ||
      inactive(target) ||
      /[:`\p{Cc}]/u.test(target) ||
      /[:\\\0]/.test(file) ||
      !name.startsWith(kind + ':') ||
      !(legacy.test(file) || bare.test(file)) ||
      paths.has(target.toLowerCase()) ||
      reserved.has('.shift/' + target.toLowerCase()) ||
      store.proof(mechanism(target)) ||
      store.proof(key('.shift/' + target))
    ) {
      review.push({
        file,
        reason: 'Choose a distinct visible ' + kind + ':subject without reserved characters, prior addresses or references.',
      })
      continue
    }
    paths.add(target.toLowerCase())
    if (!record) {
      moves.push({ file, target, missing: true })
      continue
    }
    let text = choice.text
    if (text === undefined) {
      if (bare.test(file)) text = record.text
      else if (/^knowledge\/traps[-.]/.test(file)) text = experience(record.text)
    }
    if (typeof text !== 'string' || !text.trim()) {
      review.push({ file, name, reason: 'Review the meaning and supply the complete replacement text.' })
      continue
    }
    const problem = checkKnowledge({ name: target.slice(10), text })
    if (problem) throw Error(problem)
    checkNewKnowledge(name, text)
    const outline = value => [false, true].map(shadow => headings(value, shadow).map(({ level, title }) => [level, title]))
    if (JSON.stringify(outline(record.text)) !== JSON.stringify(outline(text))) throw Error('Keep heading identities for ' + file)
    moves.push({ file, target, text })
  }
  if (unused.size) throw Error('Unknown or inactive selection: ' + [...unused].join(', '))
  return { moves, review }
}

function rewrite(store, db, moves) {
  const names = new Map(moves.map(({ file, target }) => ['.shift/' + file, '.shift/' + target]))
  const rename = path => names.get(path) ?? path
  let addresses = 0
  for (const { file, target, text } of moves) {
    if (text !== undefined) {
      const revision = 'r-' + store.next('working').toString(16).padStart(16, '0')
      const proof = store.proof(mechanism(file))
      if (proof) {
        // A rename alone leaves the measured bytes intact. Never revive a stale confirmation.
        const prior = store.working.get(file)
        const unchanged = prior.revision === proof.revision && prior.text === text && proof.record === contentID(text)
        store.setProof(mechanism(target), unchanged ? { ...proof, revision } : proof)
        db.removeSync(mechanism(file))
      }
      store.working.set(target, { text, revision })
      store.working.delete(file)
    }
    const path = '.shift/' + file
    const address = store.proof(key(path))
    if (!address) continue
    if (address.path !== path || (!address.deleted && store.proof('address-file:' + address.number) !== path))
      throw Error('Inconsistent address for ' + path)
    db.removeSync(key(path))
    store.setProof(key(rename(path)), { ...address, path: rename(path) })
    if (!address.deleted) store.setProof('address-file:' + address.number, rename(path))
    addresses++
  }
  if (addresses) {
    const meta = store.proof('meta:addresses')
    store.setProof('meta:addresses', { ...meta, revision: meta.revision + 1 })
  }
  const links = store.links()
  if (links.some(row => names.has(row.file) || names.has(row.document)))
    store.setLinks(links.map(row => ({ ...row, file: rename(row.file), document: rename(row.document) })))
  // Carry original measurements verbatim. Edited evidence must still require review.
  const marks = store.proof('meta:annotations')
  if (marks) {
    let changed = false
    for (const row of marks.rows) {
      if (!row.places.some(place => names.has(place.target.path))) continue
      for (const place of row.places) place.target.path = rename(place.target.path)
      row.revision = 'n-' + randomUUID()
      changed = true
    }
    if (changed) store.setProof('meta:annotations', marks)
  }
  const sources = store.proof('meta:sources')
  if (sources?.some(row => names.has(row.path))) {
    const next = sources.map(row => {
      if (!names.has(row.path)) return row
      const path = rename(row.path)
      return { ...row, path, id: contentID(JSON.stringify([path, row.section])), revision: randomUUID() }
    })
    if (new Set(next.map(row => row.id)).size !== next.length) throw Error('Conflicting source checks')
    store.setProof('meta:sources', next)
  }
}

export function transitionKnowledge(directory, choices = {}, output, revision) {
  const dir = join(realpathSync(directory), '.shift')
  if (!lstatSync(dir).isDirectory()) throw Error('Check the project directory.')
  checkRegistration(dir)
  if (list(join(dir, 'drafts')).length) throw Error('Finish or preserve drafts with 0.86.0 first.')
  const source = dataPath(join(dir, 'history.db'))
  const info = exists(source)
  if (info && (!info.isFile() || info.nlink !== 1 || realpathSync(source) !== source)) throw Error('Expected an independent archive.')
  requireCleanTarget(source)
  const readSettings = () => {
    const path = join(dir, 'settings.toml')
    const info = lstatSync(path)
    if (!info.isFile() || info.nlink !== 1) throw Error('Expected independent project settings.')
    return readFileSync(path, 'utf8')
  }
  const settings = readSettings()
  const readInputs = () => fileRecords(dir, settings, list(join(dir, 'knowledge')))
  const inputs = readInputs()
  const absent = inputs.filter(row => row.absent).map(row => row.relative)
  const original = info ? readFileSync(source) : null
  const sourceID = original ? contentID(original) : 'empty'
  const proof = transitionProof(dir, settings, inputs, sourceID)
  const token = contentID(JSON.stringify([proof, choices]))
  if (output && revision !== token) throw Error('Preview the current archive and choices again.')
  const file = output ? resolve(output) + '.stage-' + randomUUID() : source
  if (output) {
    const rel = relative(realpathSync(directory), realpathSync(dirname(resolve(output))))
    if (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) throw Error('Choose a private output outside the project.')
    if (exists(resolve(output))) throw Error('Choose a new output file.')
    requireCleanTarget(resolve(output))
    if (original) writeFileSync(file, original, { mode: 0o600, flag: 'wx' })
  }
  const prepare = (store, unsettled) => {
    const imported = importRecords(store, inputs, !!output, settings).filter(path => path !== '.shift/letter.md')
    const sharedLetter = store.working.has('letter.md')
    const { moves, review } = planRecords(store, choices, dir, settings)
    const plan = {
      revision: token,
      unsettled,
      imported,
      absent,
      sharedLetter,
      records: store.working.size,
      moves: moves.map(({ file, target, missing }) => ({ file, target, ...(missing ? { missing } : {}) })),
      review,
    }
    return { moves, plan }
  }
  if (!original && !output) return prepare(previousArchive(), []).plan
  try {
    const db = openStore(file, !output, { create: !original, recover: false })
    let plan
    try {
      db.verify()
      const operation = () => {
        if (!original) {
          db.putSync('meta:format', 'shift-sqlite-v1')
          db.putSync('meta:initialized', true)
        }
        const store = previousArchive(db)
        const unsettled = [...db.getRange({ start: 'shifts:', end: 'shifts;' })]
          .filter(({ value }) => ['pending', 'unsettled'].includes(value.state))
          .map(({ value }) => value.id)
        const prepared = prepare(store, unsettled)
        plan = prepared.plan
        if (!output) return
        if (plan.review.length) throw Error('Resolve all review items before export.')
        rewrite(store, db, prepared.moves)
        publishRecords(db, store, settings)
        db.putSync('meta:transition', { proof, plan: token })
      }
      if (output) db.transactionSync(operation)
      else db.read(operation)
      db.verify()
    } finally {
      db.close()
    }
    if (output) {
      requireCleanTarget(source)
      if (
        JSON.stringify(inputs) !== JSON.stringify(readInputs()) ||
        settings !== readSettings() ||
        (original ? !original.equals(readFileSync(source)) : exists(source))
      )
        throw Error('Archive changed during export.')
      requireCleanTarget(resolve(output))
      plan.digest = contentID(readFileSync(file))
      linkSync(file, resolve(output))
    }
    return plan
  } finally {
    if (output) rmSync(file, { force: true })
  }
}
if (import.meta.main) {
  const [action, project, plan, token, output, ...rest] = process.argv.slice(2)
  if (!project || rest.length || !((action === 'preview' && !token) || (action === 'export' && token && output)))
    throw Error('Use preview PROJECT [PLAN] or export PROJECT PLAN REVISION NEW_FILE. Pass - for automatic selections.')
  const choices = !plan || plan === '-' ? {} : JSON.parse(readFileSync(plan, 'utf8'))
  console.log(JSON.stringify(transitionKnowledge(project, choices, output, token), null, 2))
}
