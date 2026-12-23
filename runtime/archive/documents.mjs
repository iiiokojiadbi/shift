// The working tree owns the file. The SQLite writer lock serializes participating
// editors, and a fresh disk read reconciles external edits and interrupted commits.
import { isUtf8 } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import {
  anchorIndex,
  characterCount,
  documentFile,
  editableToc,
  managedNavigation,
  outlineText,
  parseSettings,
  shadowMode,
  shadowSettings,
  shadowShape,
} from './anchors.mjs'
import { contentID } from './records.mjs'
import { openStore } from './store.mjs'

const format = 'shift-documents-v1'

function physical(root, path, document = true) {
  if (
    typeof path !== 'string' ||
    (document && !documentFile(path, true)) ||
    /[\\:\0]/.test(path) ||
    path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
  )
    throw Error('Invalid document path')
  let file = root
  for (const part of path.split('/')) {
    file = join(file, part)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (stat && !(stat.isFile() || stat.isDirectory())) return null
  }
  return file
}

function fileSignature(info) {
  return [info.dev, info.ino, info.nlink, info.size, info.mtimeNs, info.ctimeNs].join(':')
}

function contents(file, info = lstatSync(file, { bigint: true, throwIfNoEntry: false })) {
  if (!info) return null
  if (!info.isFile() || info.nlink !== 1n) throw Error('Linked or invalid Markdown file')
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const actual = fstatSync(fd, { bigint: true })
    if (!actual.isFile() || fileSignature(actual) !== fileSignature(info) || realpathSync(file) !== file)
      throw Error('Document changed during read')
    const bytes = readFileSync(fd)
    if (
      fileSignature(fstatSync(fd, { bigint: true })) !== fileSignature(actual) ||
      fileSignature(lstatSync(file, { bigint: true })) !== fileSignature(actual)
    )
      throw Error('Document changed during read')
    if (!isUtf8(bytes) || bytes.includes(0)) throw Error('Expected UTF-8 text')
    return bytes.toString('utf8')
  } finally {
    closeSync(fd)
  }
}

// Ordinary glossary reads must not populate the document editor cache.
// Older settings also accept filenames without a .md suffix.
export function glossaryText(history, path) {
  const root = realpathSync(dirname(dirname(history)))
  const file = physical(root, path, false)
  return file ? contents(file) : null
}

function checkCache(db) {
  if (db.get('format') !== format) {
    if (db.getCount()) throw Error('Unrecognized document cache')
    db.putSync('format', format)
  }
}

function document(db, root, request) {
  checkCache(db)
  const { file: path, revision, text } = request
  const key = `doc/${contentID(path)}`
  let current = db.get(key)
  function observe(value) {
    const digest = value === null ? null : contentID(value)
    // Keep an outstanding editor's revision when upgrading a v1 text row.
    if (!current || current.digest !== digest) {
      const same = current && current.text === value
      current = { path, revision: same ? current.revision : `d-${randomUUID()}`, digest }
      db.putSync(key, current)
    }
    return { path, revision: current.revision, text: value }
  }

  // Even an unavailable file invalidates an outstanding editor revision.
  if (request.action === 'document-read' && request.shadow) {
    const source = shadowFile(root, path)
    const observed = observe(source ? contents(source.file, source.stat) : null)
    if (request.navigation && source) observed.stamp = source.stamp
    return observed
  }
  const file = physical(root, path)
  if (!file) throw Error('Linked or invalid Markdown path')
  const base = contents(file)
  const observed = observe(base)
  if (request.action === 'document-read') return observed
  // Return a conflict instead of throwing inside the transaction. The new
  // baseline must commit even when an editor submitted an obsolete revision.
  const create = base === null && request.create === true && revision === 'new'
  if (!create && (base === null || revision !== current.revision)) return null
  if (typeof text !== 'string' || !text.trim() || text.includes('\0') || !text.isWellFormed()) throw Error('Expected nonempty UTF-8 text')
  if (base === text) return observed
  const conflict = replaceFile(root, path, file, base, text, create)
  if (conflict) {
    observe(conflict.last)
    return null
  }
  return observe(text)
}

function replaceFile(root, path, file, base, text, create, markdown = true) {
  const temporary = join(dirname(file), `.shift-${randomUUID()}.tmp`)
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 })
  try {
    const mode = lstatSync(file, { throwIfNoEntry: false })?.mode
    if (mode !== undefined) chmodSync(temporary, mode & 0o777)
    const actual = physical(root, path, markdown)
    if (!actual) throw Error('Linked or invalid Markdown path')
    const last = contents(actual)
    if (last !== base) return { last }
    if (create) linkSync(temporary, file)
    else renameSync(temporary, file)
  } finally {
    if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary)
  }
}

export async function documentCall(history, request, record) {
  const dir = dirname(history)
  if (!lstatSync(dir).isDirectory()) throw Error('Expected a private directory')
  const root = realpathSync(dirname(dir))
  if (!request.shadow && !physical(root, request.file)) throw Error('Linked or invalid Markdown path')
  const path = join(dir, 'documents.db')
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && !info.isFile()) throw Error('Invalid document cache')
  const db = openStore(path)
  try {
    const row = db.transactionSync(() => document(db, root, request))
    if (record && row?.text != null) {
      row.hints = navigation(root, record, sourceText(root, row.text, record)).hints
      if (row.stamp) row.stamp += '#' + record.revision
    }
    return row
  } finally {
    db.close()
  }
}

// The archive retains only authored hints. The document cache is disposable.
// A revision covers both the exact bytes read and the last annotation transaction.
function shadowFile(root, path) {
  if (path.split('/').some(part => /^\.(git|shift)$/i.test(part))) throw Error('Private document path')
  const file = physical(root, path)
  if (!file) return null
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!stat?.isFile() || stat.nlink !== 1n) return null
  const millis = ns => Number(ns / 1000000n) + Number(ns % 1000000n) / 1e6
  return { file, stat, stamp: `${millis(stat.mtimeNs)}:${stat.size}:${millis(stat.ctimeNs)}` }
}
const shadowKey = path => 'shadow:' + contentID(path)

// Resolve Git once, outside the archive writer. Recheck the worktree's own
// HEAD under the lock. Detached, sparse and transitioning checkouts cannot
// prove that a missing file belongs to the branch which saved its hints.
export function checkoutGuard(history, missing) {
  const root = realpathSync(dirname(dirname(history)))
  const unknown = () => null
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_INDEX_FILE) return unknown
  const run = (...args) =>
    spawnSync('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      timeout: 2000,
      windowsHide: true,
    })
  const git = run('rev-parse', '--absolute-git-dir')
  if (git.status !== 0) {
    if (git.status !== 128 || !git.stderr?.startsWith('fatal: not a git repository (or any ')) return unknown
    return () => {
      try {
        for (let dir = root; ; dir = dirname(dir)) {
          if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) return null
          if (dir === dirname(dir)) return 'no-git'
        }
      } catch {
        return null
      }
    }
  }
  const dir = git.stdout.trimEnd()
  const ref = run('symbolic-ref', '-q', 'HEAD')
  if (ref.status !== 0 || !ref.stdout.startsWith('refs/heads/')) return unknown
  // An indirect ref backend may leave a constant placeholder in HEAD.
  const expected = 'ref: ' + ref.stdout.trimEnd()
  const key = contentID(dir + '\0' + expected)
  function current() {
    try {
      if (
        ['index.lock', 'HEAD.lock', 'rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD'].some(name =>
          lstatSync(join(dir, name), { throwIfNoEntry: false }),
        )
      )
        return null
      return contents(join(dir, 'HEAD'))?.trimEnd() === expected ? key : null
    } catch {
      return null
    }
  }
  const initial = current()
  if (!initial) return unknown
  if (!missing) return current
  // Checkout can publish the new index and release index.lock before
  // changing HEAD. Never treat a staged deletion as final in that window.
  function indexStamp() {
    try {
      const info = lstatSync(join(dir, 'index'), { bigint: true, throwIfNoEntry: false })
      return info ? fileSignature(info) : ''
    } catch {
      return null
    }
  }
  const index = indexStamp()
  if (index === null) return unknown
  const paths = missing.map(([path]) => path)
  const staged = run(
    'diff',
    '--cached',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--relative',
    '--name-only',
    '-z',
    '--',
    ...paths,
  )
  if (staged.status !== 0) return unknown
  const tracked = run('ls-files', '-v', '-z', '--', ...paths)
  if (tracked.status !== 0) return unknown
  const changed = new Set(staged.stdout.split('\0'))
  for (const row of tracked.stdout.split('\0')) if (row && !row.startsWith('H ')) changed.add(row.slice(2))
  return path => (!changed.has(path) && current() === initial && indexStamp() === index ? initial : null)
}

// Do not attribute a nested repository's files to the outer checkout.
// Advice kept when editing a sibling may belong to another branch.
function documentCheckout(root, path, guard, previous) {
  const checkout = guard?.(path)
  if (!checkout || (previous && previous.checkout !== checkout)) return null
  let current = root
  try {
    for (const part of path.split('/').slice(0, -1)) {
      current = join(current, part)
      const info = lstatSync(current, { throwIfNoEntry: false })
      if (!info) break
      if (!info.isDirectory() || lstatSync(join(current, '.git'), { throwIfNoEntry: false })) return null
    }
  } catch {
    return null
  }
  return checkout
}

function localAdvice(record, tree) {
  return record.versions.some(row => row.tree === tree) || record.selection?.tree === tree || record.managed?.includes(tree)
}

// Reconcile only an exact snapshot of the current tree. Keep retired
// versions in private history, never in the exact-match or anchor search.
function retireMissing(history, root, store, request) {
  const checkout = request.checkout()
  if (!checkout) return 0
  const tree = contentID(root)
  checkSettings(root, request.expected?.settings ?? null)
  let retired = 0
  for (const [path, revision] of request.missing) {
    const record = annotation(store, path)
    if (!revision || record.revision !== revision || !localAdvice(record, tree)) continue
    const versions = record.versions.filter(row => row.tree === tree)
    const selection = record.selection?.tree === tree ? record.selection : undefined
    if (versions.some(row => row.checkout !== checkout) || (selection && selection.checkout !== checkout)) continue
    if (!versions.length && !selection) continue
    if (path.split('/').some(part => /^\.shift$/i.test(part)) || !absentAddress(history, store, path)) continue
    const updated = { ...record, revision: randomUUID(), versions: record.versions.filter(row => row.tree !== tree) }
    if (selection) delete updated.selection
    if (record.managed) updated.managed = record.managed.filter(key => key !== tree)
    if (record.markers) delete updated.markers[tree]
    updated.retired = [...(record.retired ?? []), { versions, selection }]
    if (documentCheckout(root, path, request.checkout) !== checkout || !absentAddress(history, store, path)) continue
    store.setProof(shadowKey(path), updated)
    retired++
  }
  return retired
}

function annotation(store, path) {
  const saved = store?.proof?.(shadowKey(path))
  if (saved && saved.path !== path) throw Error('Invalid Shadow Docs record')
  return saved ?? { path, versions: [], revision: '' }
}

function sourceAt(root, source, record) {
  const text = contents(source.file, source.stat)
  if (text === null) throw Error('Document removed')
  return sourceText(root, text, record)
}

const sourceDigest = (root, text) => contentID(root + '\0' + text)

function sourceText(root, text, record) {
  const digest = sourceDigest(root, text)
  const revision = 'a-' + contentID(JSON.stringify([record.path, digest, record.revision]))
  const current = record.versions.find(row => row.digest === digest)
  return { text, digest, revision, current }
}

// Prefer a snapshot of this exact version. Otherwise only the last local
// version may supply anchors. An empty version also records intentional removal.
function binding(row) {
  return row.binding ?? contentID(JSON.stringify([row.source, row.anchor]))
}

function navigation(root, record, source, inspection) {
  const tree = contentID(root)
  const base = source.current ?? record.versions.find(row => row.tree === tree)
  const saved = base?.hints ?? { description: '', sections: [] }
  const hints = { description: source.current?.hints.description ?? '', sections: [] }
  if (record.selection?.tree === tree) hints.selection = record.selection.names
  if (record.managed?.includes(tree)) hints.managed = true
  const positions = []
  // A review pointer carries no previous advice. An edit to another hint
  // must not silently resolve a description awaiting a separate decision.
  const reviews = []
  if ((!source.current && saved.description) || saved.descriptionPending) reviews.push({ title: '', reason: 'file changed' })
  let index
  const anchors = () => (index ??= anchorIndex(source.text, shadowMode(record.path)))
  const explanations = []
  let targets
  if (inspection?.sections) {
    const savedTitles = new Set(saved.sections.map(row => row.title))
    targets = new Set(inspection.sections.map(title => (savedTitles.has(title) ? title : (anchors().address(title) ?? title))))
  }
  const query = inspection?.query
  const exact = inspection?.section
  const requested = (title, summary) =>
    (!exact || title === exact) &&
    (!targets || targets.has(title)) &&
    (!query || title.toLowerCase().includes(query) || summary?.toLowerCase().includes(query))
  for (const row of saved.sections) {
    const { title, summary, virtual } = row
    if (!row.anchor && source.current && !row.pending) {
      hints.sections.push({ title, summary })
      continue
    }
    const { verified: located, ...match } =
      row.anchor && row.source === source.digest
        ? { verified: true, location: 'exact', first: row.anchor.first, after: row.anchor.after }
        : anchors().locate(row)
    const verified = located && !row.pending
    const state = verified ? (summary || row.pin ? 'verified' : 'empty') : 'review'
    if (row.pin) match.pin = true
    const position = { title, virtual, state, ...match, ...(!verified && summary ? { unverified: summary } : {}) }
    positions.push(position)
    if (!verified && inspection && requested(title, summary)) explanations.push({ row, match: position })
    if (!verified) {
      const candidate = match.candidate ?? (match.first === undefined ? undefined : { first: match.first, after: match.after })
      const reason = match.location === 'exact' || match.location === 'moved' ? 'context or dependencies changed' : match.location
      reviews.push({ title, virtual, ...(virtual ? { binding: binding(row) } : {}), reason, ...(candidate ? { candidate } : {}) })
    }
    if (verified)
      hints.sections.push({
        title,
        summary,
        ...(row.pin ? { pin: true } : {}),
        ...(virtual ? { binding: binding(row), first: match.first, after: match.after } : {}),
      })
  }
  if (explanations.length) anchors().explainAll(explanations)
  if (reviews.length) hints.reviews = reviews
  const descriptionSource = saved.descriptionPending ? saved.descriptionSource : base?.digest
  return { tree, saved, hints, positions, anchors, descriptionSource, requested }
}

function previousHints({ hints }) {
  return { description: hints.description, sections: hints.sections.map(({ title, summary }) => ({ title, summary })) }
}

// Hold the history snapshot only while collecting authored annotations.
// The disposable cache has its own writer, shared with the document editor.
export function shadowRecords(store, paths, missing) {
  if (store && missing) {
    const included = new Set(paths.map(shadowKey))
    for (const key of store.shadowKeys()) {
      if (included.has(key)) continue
      const record = store.proof(key)
      if (record.versions.length || record.selection) missing.push(record)
    }
  }
  return paths.map(path => annotation(store, path))
}

function cacheForMap(history) {
  const path = join(dirname(history), 'documents.db')
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && !info.isFile()) return
  return openStore(path, false, { busyTimeout: 40 })
}

// A second edit in the same filesystem tick can leave size and time unchanged.
// Trust a signature only after a read made outside that window. Never refresh
// an access time on hits or stamp a failed read as clean.
const tick = 2000
// Includes file and outline sizes measured with o200k_base. Bump when either representation changes.
const indexVersion = 12

// Keep large outlines off SQLite overflow pages as far as possible. A scan
// looks up adjacent keys repeatedly, even when none of the Markdown changed.
function packShape(data) {
  const json = JSON.stringify(data)
  return json.length < 1024 ? data : Buffer.from(Bun.zstdCompressSync(json)).toString('base64')
}

function unpackShape(saved) {
  return typeof saved === 'string' ? JSON.parse(Buffer.from(Bun.zstdDecompressSync(Buffer.from(saved, 'base64'))).toString()) : saved
}

// Persist only the verified ranges. For pinned documents even a warm hit
// checks the live bytes before quoting them, reusing the outline on a match.
function withPassages(data, snapshot) {
  const ranges = data.hints?.sections.filter(row => row.pin)
  if (!ranges?.length) return data
  const lines = snapshot.text.split(/\r?\n/)
  const pins = ranges.map(({ title, first, after }) => ({ section: title, text: lines.slice(first, after).join('\n'), virtual: true }))
  return { ...data, hints: { ...data.hints, pins } }
}

function projectedEntry(db, updates, root, source, record) {
  const key = contentID(record.path)
  const statKey = 'shadow-stat/' + key
  const shapeKey = 'shadow-shape/' + key
  const checked = Date.now()
  const signature = fileSignature(source.stat)
  const trusted = Math.max(Number(source.stat.mtimeMs), Number(source.stat.ctimeMs)) < checked - tick
  const tree = contentID(root)
  let previous, data
  try {
    // A concurrent publisher must not pair an old signature with a newer outline.
    db?.read(() => {
      const row = db.get(statKey)
      if (row?.version !== indexVersion || row.tree !== tree || row.annotation !== record.revision) return
      data = unpackShape(db.get(shapeKey))
      if (data?.shape && Array.isArray(data.shape.boundaries)) previous = row
    })
  } catch {
    previous = undefined
  }
  if (
    previous?.trusted &&
    trusted &&
    previous.signature === signature &&
    checked >= previous.checked &&
    !data.hints?.sections.some(row => row.pin)
  )
    return data
  const snapshot = sourceAt(root, source, record)
  const { digest } = snapshot
  if (previous?.digest !== digest) {
    const hints = record.versions.length || record.managed || record.selection ? navigation(root, record, snapshot).hints : undefined
    const shape = shadowShape(snapshot.text, hints?.managed, shadowMode(record.path))
    data = { shape, ...(hints ? { hints } : {}) }
    try {
      const { tokens } = require('./tokens.mjs')
      const size = text => ({ characters: characterCount(text), tokens: tokens(text) })
      data.sizes = { file: size(snapshot.text), outline: size(outlineText(record.path, shape, hints)) }
    } catch {
      // Tokenizer availability must not decide whether a document exists.
      return withPassages(data, snapshot)
    }
    if (db) {
      try {
        updates.set(shapeKey, packShape(data))
      } catch {
        // Never advance the signature without its matching outline.
        return withPassages(data, snapshot)
      }
    }
  }
  if (
    !previous ||
    previous.signature !== signature ||
    previous.trusted !== trusted ||
    previous.digest !== digest ||
    checked < previous.checked
  )
    updates.set(statKey, { version: indexVersion, tree, annotation: record.revision, signature, trusted, checked, digest })
  return withPassages(data, snapshot)
}

export function shadowMap(history, records, cache, sameDirectory, missing) {
  const present = sameDirectory()
  const root = realpathSync(dirname(dirname(history)))
  const entries = {}
  const updates = new Map()
  let db
  let generation
  let bytes = 0
  let next
  try {
    if (present && cache) {
      try {
        db = cacheForMap(history)
        if (db) {
          generation = db.revision()
          if (db.get('format') !== format && db.getCount()) throw Error('Unknown cache')
        }
      } catch {
        db?.close()
        db = undefined
      }
    }
    for (const [i, record] of records.entries()) {
      if (bytes >= 4 * 1024 * 1024) {
        next = i
        break
      }
      const path = record.path
      try {
        const source = shadowFile(root, path)
        if (!source) {
          if (record.revision) missing?.push(record)
          continue
        }
        const data = projectedEntry(db, updates, root, source, record)
        const entry = { stamp: source.stamp + '#' + record.revision, ...data }
        entries[path] = entry
        bytes += Buffer.byteLength(JSON.stringify(entry))
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') entries[path] = { stamp: 'unavailable' }
      }
    }
    if (db && updates.size && sameDirectory()) {
      try {
        db.transactionSync(() => {
          if (db.revision() !== generation) return
          checkCache(db)
          for (const [key, value] of updates) db.putSync(key, value)
        })
      } catch {
        // A busy or unavailable cache must never prevent a live observation.
      }
    }
    if (!missing?.length) return { entries, next }
    const tree = contentID(root)
    const absent = missing.filter(row => localAdvice(row, tree) && absentAddress(history, null, row.path))
    return { entries, next, missing: absent.map(row => [row.path, row.revision]) }
  } finally {
    db?.close()
  }
}

// A preparation covers a single annotation snapshot and the source actually
// returned. No history of reads or copies of the document are needed.
function hintRevision(snapshot, scope) {
  return 'h-' + contentID(JSON.stringify([snapshot.revision, snapshot.digest, scope])) + scope
}

function prepareHints(snapshot, { hints, anchors, positions }, { sections, allowLarge }) {
  if (!sections) return { revision: hintRevision(snapshot, '') }
  if (!sections.length) throw Error('Cannot prepare an empty selection.')
  const selected = []
  for (const title of sections) {
    const virtual = hints.sections.find(row => row.title === title && row.first !== undefined)
    if (virtual) {
      selected.push({ first: virtual.first, after: virtual.after })
      continue
    }
    const address = anchors().address(title)
    // Like a section read, never reinterpret a lost full path as a suffix.
    const unresolved = hints.reviews?.some(row => (row.title === title || row.title === address) && (row.virtual || !row.candidate))
    if (unresolved || !address || !anchors().unique(address))
      return { error: 'Cannot prepare a missing, ambiguous or pending virtual section. Use a current full path or read the whole file.' }
    const target = anchors().range(title)
    const problem = !allowLarge && anchors().sizeProblem(target)
    if (problem)
      return {
        oversized: true,
        error: `Section at line ${target.first + 1} has ${problem}. Choose smaller sections with doc_outline. Use allowLarge=true only to read the full parent for nested hints or pins.`,
      }
    selected.push(target)
  }
  const ranges = []
  for (const row of selected.sort((a, b) => a.first - b.first)) {
    const last = ranges.at(-1)
    if (last && row.first <= last.after) last.after = Math.max(last.after, row.after)
    else ranges.push(row)
  }
  const scope = ranges.map(({ first, after }) => `:${first}-${after}`).join('')
  const definition = anchors().outsideDefinition(positions, ranges)
  return { ranges, revision: hintRevision(snapshot, scope), definition }
}

function checkedScope(snapshot, revision) {
  if (revision === snapshot.revision) return
  if (typeof revision !== 'string' || !revision.startsWith('h-'))
    throw Error('Revision conflict: reread the document and inspect its annotations again.')
  const [token, ...ranges] = revision.split(':')
  if (revision !== hintRevision(snapshot, revision.slice(token.length)))
    throw Error('Revision conflict: prepare the current source again before saving hints.')
  // Only a prepared revision can authorize a write. No ranges on that
  // revision means the entire file was returned.
  return { ranges: ranges.length ? ranges.map(range => range.split('-').map(Number)) : undefined }
}

export function shadowOperation(history, store, r) {
  const root = realpathSync(dirname(dirname(history)))
  if (r.action === 'shadow-retire') return retireMissing(history, root, store, r)
  if (r.action === 'shadow-clean' || r.action === 'shadow-clean-preview') return prepareCleanup(root, store, r)
  if (r.action === 'shadow-preview' || r.action === 'shadow-import') return importManaged(root, store, r)
  if (r.action === 'shadow-list') {
    const entries = {}
    let bytes = 0
    for (const [i, path] of r.paths.entries()) {
      // Keep a batch within the transport buffer even for a large documentation tree.
      if (bytes >= 4 * 1024 * 1024) return { entries, next: i }
      const record = annotation(store, path)
      try {
        const source = shadowFile(root, path)
        if (!source) continue
        const entry = { stamp: source.stamp + '#' + record.revision }
        if (!r.stampsOnly) {
          const snapshot = sourceAt(root, source, record)
          entry.text = snapshot.text
          bytes += Number(source.stat.size)
          if (record.versions.length || record.managed || record.selection) entry.hints = navigation(root, record, snapshot).hints
        }
        entries[path] = entry
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') entries[path] = { stamp: 'unavailable' }
      }
    }
    return { entries }
  }
  const { file: path } = r
  const source = shadowFile(root, path)
  if (!source) throw Error('Choose a visible Shadow Docs path.')
  const record = annotation(store, path)
  const snapshot = sourceAt(root, source, record)
  const { text, digest, revision, current } = snapshot
  const inspect = r.action === 'shadow-inspect' && r.explain !== false
  const view = navigation(root, record, snapshot, inspect || r.action === 'shadow-review' ? r : undefined)
  const { tree, saved, hints, positions, anchors, descriptionSource } = view
  if (r.action === 'shadow-review') {
    if (!hints.reviews?.length) return null
    const prior = new Map(saved.sections.map(row => [row.title, row]))
    const results = new Map(positions.map(row => [row.title, row]))
    const pending =
      r.query || r.section
        ? hints.reviews.filter(({ title }) =>
            view.requested(title, title ? prior.get(title)?.summary : (saved.previousDescription ?? saved.description)),
          )
        : hints.reviews
    if (!pending.length) return null
    const before = r.files?.[path]
    let baseline, compare
    function change(row, candidate) {
      if (before === undefined) return
      if (Math.max(text.length, before.length) > 1024 * 1024) return { unavailable: 'comparison limit' }
      // A sibling edit can retain a hint from a different version of this file.
      const original = row ? row.source : descriptionSource
      if (!original) return { unavailable: 'unknown baseline' }
      baseline ??= sourceDigest(root, before)
      if (original !== baseline) return { unavailable: 'baseline mismatch' }
      compare ??= anchors().compare(before)
      return compare(row, candidate)
    }
    return {
      path,
      revision,
      pending: pending.map(({ title, reason, virtual, candidate }) => {
        const row = prior.get(title)
        const result = results.get(title)
        return {
          title,
          reason,
          location: result?.location,
          checks: result?.checks,
          virtual,
          pin: row?.pin,
          previous: title ? row?.summary : (saved.previousDescription ?? saved.description),
          previousLines: row?.anchor && String(row.anchor.first + 1) + '-' + row.anchor.after,
          candidate: candidate && String(candidate.first + 1) + '-' + candidate.after,
          change: change(row, candidate),
        }
      }),
    }
  }
  if (r.action === 'shadow-inspect') {
    const prepared = r.prepare ? prepareHints(snapshot, view, r) : undefined
    if (prepared?.oversized) return prepared
    return {
      text,
      revision,
      hints,
      positions,
      ...(prepared ? { prepared } : {}),
      stamp: source.stamp + '#' + record.revision,
      ...(hints.reviews?.some(row => !row.title) ? { previousDescription: saved.previousDescription ?? saved.description } : {}),
      ...(r.details ? { previous: record.versions.filter(row => row !== current).map(previousHints) } : {}),
    }
  }
  const preparation = checkedScope(snapshot, r.revision)
  const scope = preparation?.ranges
  function publish(updated) {
    const next = navigation(root, updated, sourceText(root, text, updated)).hints
    store.setProof(shadowKey(path), updated)
    return {
      revision: 'a-' + contentID(JSON.stringify([path, digest, updated.revision])),
      previous: record.revision,
      stamp: source.stamp + '#' + updated.revision,
      hints: next,
    }
  }
  if (r.action === 'shadow-confirm') {
    if (r.revision !== revision) throw Error('Use the navigation revision from the review report.')
    const { selection } = r
    const next = confirmHints(selection, view, digest)
    const latest = sourceAt(root, source, record)
    if (latest.revision !== revision) throw Error('Document changed during confirmation.')
    checkSettings(root, r.expected?.settings ?? null, 'Settings changed. Review the current document selection.')
    const result = publish({
      ...record,
      revision: randomUUID(),
      versions: [
        { tree, digest, hints: next, checkout: documentCheckout(root, path, r.checkout, current) },
        ...record.versions.filter(row => row !== current),
      ],
    })
    return { path, revision: result.revision, remaining: result.hints.reviews?.length ?? 0 }
  }
  if (r.action === 'shadow-select') {
    const updated = { ...record, revision: randomUUID() }
    if (r.selection === null) delete updated.selection
    else updated.selection = { tree, names: r.selection, checkout: documentCheckout(root, path, r.checkout) }
    return publish(updated)
  }
  const next = retainedHints(saved, hints)
  const seen = new Set()
  for (const { section: title, lines = '', text: summary } of r.hints ?? [r]) {
    if (
      typeof title !== 'string' ||
      typeof lines !== 'string' ||
      typeof summary !== 'string' ||
      !title.isWellFormed() ||
      !summary.isWellFormed() ||
      /[\r\n\0]/.test(title + summary)
    )
      throw Error('Use one line per navigation hint.')
    if (seen.has(title)) throw Error('Edit each hint only once.')
    seen.add(title)
    const value = summary.trim()
    if (/<!--\s*\/?shift:docs/.test(value)) throw Error('Reserved map marker in navigation hint.')
    const pin = r.action === 'shadow-pin'
    if (pin && (!title || !lines || lines === 'remove')) throw Error('Pin a named range of lines.')
    if (!preparation && (pin || value || (lines && lines !== 'remove')))
      throw Error('Update and restart Shift, then use prepare before saving a hint or pin.')
    if (!title) {
      if (lines) throw Error('Supply a virtual section title with lines.')
      if (scope && value) throw Error('Prepare the whole file to describe it.')
      next.description = value
    } else {
      if (!title.trim() || title.trim() !== title || (lines && /<!--|\\$/.test(title))) throw Error('Invalid section title.')
      const old = next.sections.find(row => row.title === title)
      next.sections = next.sections.filter(row => row !== old)
      if (lines === 'remove') {
        if (!old?.virtual || value) throw Error('Remove an existing virtual section with an empty replacement.')
      } else {
        if (old?.virtual && !lines) throw Error('Supply the current lines for a virtual section, or "remove".')
        if (value || lines) {
          const anchor = anchors().captureHint(title, lines)
          if (scope && !scope.some(([first, after]) => first <= anchor.first && anchor.after <= after))
            throw Error('Prepare the section or lines you are annotating: ' + title)
          const active = hints.sections.find(row => row.title === title && row.first === anchor.first && row.after === anchor.after)
          next.sections.push({
            title,
            summary: value,
            source: digest,
            anchor,
            ...(lines ? { virtual: true, binding: active?.binding ?? randomUUID() } : {}),
            ...(pin ? { pin: true } : {}),
          })
        }
      }
    }
  }
  if (!seen.has('') && hints.reviews?.some(row => !row.title)) Object.assign(next, pendingDescription(saved, descriptionSource))
  if (sourceAt(root, source, record).revision !== revision) throw Error('Document changed. Prepare the current source again.')
  const versions = record.versions.filter(row => row !== current)
  versions.unshift({ digest, tree, hints: next, checkout: documentCheckout(root, path, r.checkout, current) })
  const updated = { ...record, revision: randomUUID(), versions }
  return publish(updated)
}

// Legacy hints without anchors are verified only on their original text.
// Saving a sibling must not make the new digest proof of a match.
function retainedHints(saved, hints) {
  const pending = new Set(hints.reviews?.map(row => row.title))
  return {
    description: hints.description,
    sections: saved.sections.map(row => (!row.anchor && pending.has(row.title) ? { ...row, pending: true } : row)),
  }
}

function pendingDescription(saved, descriptionSource) {
  return { descriptionPending: true, previousDescription: saved.previousDescription ?? saved.description, descriptionSource }
}

// Validate the entire selection before replacing one version. Unselected
// hints retain their old anchors and any pending description stays private.
function confirmHints(selection, { hints, saved, anchors, descriptionSource }, digest) {
  const pending = new Map(hints.reviews?.map(row => [row.title, row]))
  function checked(text) {
    if (typeof text !== 'string' || !text.isWellFormed() || /[\r\n\0]|<!--\s*\/?shift:docs/.test(text))
      throw Error('Expected a one-line hint.')
    return text.trim()
  }
  const { sections = [], description } = selection
  if (
    !Array.isArray(sections) ||
    (!sections.length && description === undefined) ||
    Object.keys(selection).some(key => !['path', 'revision', 'description', 'sections'].includes(key))
  )
    throw Error('Select a pending description or sections.')
  const next = retainedHints(saved, hints)
  if (description !== undefined) {
    if (!pending.has('')) throw Error('Description is not pending.')
    next.description = checked(description)
  } else if (pending.has('')) Object.assign(next, pendingDescription(saved, descriptionSource))
  for (const item of sections) {
    const title = item?.title
    const review = pending.get(title)
    if (!title || !review || review.reason === 'ambiguous' || Object.keys(item).some(key => !['title', 'summary', 'lines'].includes(key)))
      throw Error('Choose unique pending sections.')
    pending.delete(title)
    const index = next.sections.findIndex(row => row.title === title)
    const old = next.sections[index]
    if (old.virtual ? typeof item.lines !== 'string' || !item.lines : item.lines !== undefined)
      throw Error('Supply current lines only for a virtual section.')
    if (!old.virtual && !anchors().unique(title)) throw Error('The full heading path changed. Inspect and annotate the current section.')
    const anchor = anchors().captureHint(title, item.lines)
    const summary = checked(item.summary)
    if (!summary && !old.pin && !old.virtual) throw Error('Supply a summary for the section.')
    next.sections[index] = {
      title,
      summary,
      anchor,
      source: digest,
      ...(old.virtual ? { virtual: true, binding: randomUUID() } : {}),
      ...(old.pin ? { pin: true } : {}),
    }
  }
  return next
}

const markerID = ({ title, summary }) => contentID(JSON.stringify([title, summary]))

function importedRecord(root, record, snapshot, report, guard) {
  const tree = contentID(root)
  const { description, sections } = report
  const { saved, anchors, descriptionSource } = navigation(root, record, snapshot)
  const next = {
    description: saved.descriptionPending ? '' : saved.description || description,
    ...(saved.descriptionPending ? pendingDescription(saved, descriptionSource) : {}),
    sections: [...saved.sections],
  }
  const conflicts = []
  if (description && saved.description && description !== saved.description) conflicts.push('description')
  if (/<!--\s*\/?shift:docs/.test(description)) conflicts.push('reserved marker')
  for (const { title, summary } of sections) {
    try {
      if (!title || /<!--\s*\/?shift:docs/.test(title + summary)) throw Error('Invalid heading or hint')
      const old = next.sections.find(row => row.title === title)
      if (old && (old.summary !== summary || old.virtual)) throw Error('Different private hint')
      if (!old) next.sections.push({ title, summary, source: snapshot.digest, anchor: anchors().captureHint(title) })
    } catch (error) {
      conflicts.push(`${title}: ${error.message}`)
    }
  }
  // Never promote a previous description or a stale section to a new file version.
  if (!snapshot.current && (saved.description || saved.sections.length)) conflicts.push('previous version')
  if (conflicts.length) {
    report.conflicts = conflicts
    return record
  }
  report.status = 'ready'
  const versions = record.versions.filter(row => row !== snapshot.current)
  versions.unshift({ digest: snapshot.digest, tree, hints: next, checkout: documentCheckout(root, record.path, guard, snapshot.current) })
  const markers = { ...record.markers, [tree]: sections.map(markerID) }
  return { ...record, versions, markers, managed: [...(record.managed ?? []), tree], revision: randomUUID() }
}

// Rebuild the preview under the same SQLite writer as the commit. A single
// conflict prevents all writes. Per-tree receipts protect subsequent removals.
function importManaged(root, store, request) {
  const tree = contentID(root)
  const reports = []
  const changes = []
  const revisions = []
  for (const path of request.paths) {
    if (!path.endsWith('.md')) throw Error('Managed import only accepts Markdown files.')
    const record = annotation(store, path)
    const file = shadowFile(root, path)
    if (!file) throw Error('Document selection changed. Preview again.')
    const snapshot = sourceAt(root, file, record)
    revisions.push([path, snapshot.revision])
    const { description, sections, archived, pins } = managedNavigation(snapshot.text)
    const report = { path, description, sections, archived, pins }
    reports.push(report)
    if (record.managed?.includes(tree)) {
      report.status = 'already imported'
      continue
    }
    const updated = importedRecord(root, record, snapshot, report, request.checkout)
    if (updated !== record) changes.push(updated)
  }
  const revision = contentID(JSON.stringify(revisions))
  if (request.action === 'shadow-preview') return { revision, documents: reports }
  if (request.revision !== revision) throw Error('Revision conflict. Preview Shadow Docs again.')
  if (reports.some(row => row.conflicts)) throw Error('Resolve conflicts in the Shadow Docs preview first.')
  for (const row of changes) store.setProof(shadowKey(row.path), row)
  return { imported: changes.length, skipped: reports.length - changes.length }
}

export function currentDocumentStamp(history, store, path) {
  const root = realpathSync(dirname(dirname(history)))
  const source = shadowFile(root, path)
  return source && source.stamp + '#' + annotation(store, path).revision
}

// Absence must be established independently of the visibility and read checks.
// A link, unreadable component or directory is never proof of deletion.
export function absentAddress(history, store, path, diskKnowledge) {
  try {
    const knowledge = path.startsWith('.shift/knowledge/')
    // A legacy key with a colon has no permissible disk counterpart.
    if (knowledge && path.includes(':')) return !store.working.get(path.slice(7))
    if (knowledge && diskKnowledge !== true && !diskKnowledge?.includes(path) && store.working.get(path.slice(7))) return false
    const file = physical(realpathSync(dirname(dirname(history))), path, !knowledge)
    if (file) lstatSync(file)
  } catch (error) {
    return error.code === 'ENOENT'
  }
  return false
}

export function knowledgeContents(history, path) {
  const file = physical(realpathSync(dirname(dirname(history))), path, false)
  return file ? contents(file) : null
}

const cleanupConflict = 'Revision conflict. Preview Shadow Docs cleanup again.'
const settingsPath = '.shift/settings.toml'

export function checkSettings(root, expected, conflict = cleanupConflict) {
  const file = physical(root, settingsPath, false)
  if (!file || contents(file) !== expected) throw Error(conflict)
  return file
}

function cleanupSettings(before, switching) {
  if (before === null) throw Error('Create .shift/settings.toml with the intended Managed roots before cleanup.')
  const parsed = parseSettings(before)
  if (typeof parsed === 'string') throw Error(parsed)
  const { dirs, shadow } = parsed.settings.docs
  if (!switching) {
    if (!shadow.length) throw Error('Use shadow-cleanup only in Shadow Docs.')
    return { settings: before, roots: shadow }
  }
  if (!dirs.length || dirs.some(dir => dir.split('/').some(part => /^\.(git|shift)$/i.test(part))))
    throw Error('Select public Managed documentation roots before switching to Shadow Docs.')
  const text = shadowSettings(before)
  const next = parseSettings(text)
  if (typeof next === 'string' || JSON.stringify(next.settings.docs.shadow) !== JSON.stringify(dirs))
    throw Error('Check the documentation roots before switching to Shadow Docs.')
  return { settings: text, roots: dirs }
}

// Keep every other byte, including the separator following each retained line.
function withoutSummaries(text, lines) {
  const remove = new Set(lines)
  return text
    .split(/(?<=\n)/)
    .filter((_, i) => !remove.has(i + 1))
    .join('')
}

// Recapture only verified locations. A passage spanning a deleted line needs
// human review, as does any hint whose target was already in doubt.
function cleanedRecord(root, record, source, report, tocMode, guard) {
  const { tree, saved, hints, positions, anchors: original, descriptionSource } = navigation(root, record, source)
  // Legacy imports kept no marker receipts. Only matching saved hints
  // demonstrate that the advice made it out of the public document.
  const known = new Set(record.markers?.[tree] ?? saved.sections.filter(row => !row.virtual && row.anchor).map(markerID))
  const plan = tocMode && !report.archived ? editableToc(source.text, tocMode === 'remove') : undefined
  let replacement = ''
  let lines = []
  if (tocMode) {
    report.tocState = report.archived ? 'archived' : (plan?.state ?? 'absent')
    if (plan && plan.state !== 'manual' && (tocMode === 'remove' || plan.state === 'stale')) {
      const rows = source.text.split(/(?<=\n)/)
      const first = plan.first + (tocMode === 'remove' ? 0 : 1)
      const after = plan.end + (tocMode === 'remove' ? 1 : 0)
      const newline = rows[plan.first].endsWith('\r\n') ? '\r\n' : '\n'
      replacement = tocMode === 'remove' ? '' : plan.rows.map(title => title + newline).join('')
      report.edit = { first, after, before: rows.slice(first, after).join(''), replacement }
      lines = rows.slice(first, after).map((_, i) => first + i + 1)
    }
  } else lines = report.sections.filter(row => known.has(markerID(row)) && original().unique(row.title)).map(row => row.line)
  report.lines = lines
  if (!lines.length && !report.edit) {
    report.review = hints.reviews?.map(row => row.title || 'File description') ?? []
    return record
  }
  const target = sourceText(root, applyCleanup(source.text, lines, report.edit), record)
  const anchors = anchorIndex(target.text)
  const matches = new Map(positions.map(row => [row.title, row]))
  const shift = at => {
    let lo = 0
    let hi = lines.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (lines[mid] <= at) lo = mid + 1
      else hi = mid
    }
    return at - lo + (report.edit && at >= report.edit.after ? (replacement.match(/\n/g)?.length ?? 0) : 0)
  }
  const sections = saved.sections.map((row, index) => {
    const match = matches.get(row.title)
    const pending = { ...row, pending: true }
    if (!match || match.state === 'review') return pending
    const first = shift(match.first)
    const after = shift(match.after)
    if (row.virtual && report.edit && match.first < report.edit.after && match.after > report.edit.first) return pending
    if (row.virtual && after - first !== match.after - match.first) return pending
    try {
      // A pre-upgrade retry must reproduce the already prepared anchor.
      // Do not add an optional diagnostic fingerprint to that snapshot.
      const legacy = target.current && !target.current.hints.sections[index]?.anchor?.proseV1
      const capture = legacy ? anchors.capture : anchors.captureHint
      const anchor = capture(row.title, row.virtual ? `${first + 1}-${after}` : undefined)
      if (anchor.first !== first || (row.virtual && anchor.hash !== row.anchor.hash)) return pending
      return { ...row, source: target.digest, anchor, ...(row.virtual ? { binding: binding(row) } : {}) }
    } catch {
      return pending
    }
  })
  const descriptionPending = hints.reviews?.some(row => !row.title)
  const previous = descriptionPending ? pendingDescription(saved, descriptionSource) : {}
  const next = { description: hints.description, ...previous, sections }
  report.rebased = sections.filter(row => !row.pending).length
  report.review = sections.filter(row => row.pending).map(row => row.title)
  if (descriptionPending) report.review.unshift('File description')
  if (target.current) {
    if (JSON.stringify(target.current.hints) !== JSON.stringify(next))
      report.conflicts = ['Different private hints for the cleaned version']
    return record
  }
  // The exact pre-cleanup snapshot stays usable if file publication fails.
  // A fresh preview can then reuse the prepared destination without a journal.
  const versions = [...record.versions]
  const checkout = documentCheckout(root, record.path, guard, source.current)
  if (!source.current)
    versions.unshift({
      tree,
      checkout,
      digest: source.digest,
      hints: { ...retainedHints(saved, hints), ...previous },
    })
  versions.unshift({ tree, digest: target.digest, hints: next, checkout })
  return { ...record, versions, revision: randomUUID() }
}

function applyCleanup(text, lines, edit) {
  if (!edit) return withoutSummaries(text, lines)
  const rows = text.split(/(?<=\n)/)
  return rows.slice(0, edit.first).join('') + edit.replacement + rows.slice(edit.after).join('')
}

function prepareCleanup(root, store, request) {
  const tocMode = request.state === 'update' || request.state === 'remove' ? request.state : undefined
  const before = request.expected?.settings ?? null
  checkSettings(root, before)
  const switching = request.state === 'switch'
  const { settings, roots } = cleanupSettings(before, switching)
  const tree = contentID(root)
  const changes = []
  const files = []
  const documents = []
  let imported = 0
  for (const path of request.paths) {
    if (!path.endsWith('.md')) throw Error('Expected a Markdown file.')
    const original = annotation(store, path)
    const file = shadowFile(root, path)
    if (!file) throw Error(cleanupConflict)
    const source = sourceAt(root, file, original)
    const report = { path, ...managedNavigation(source.text, true), lines: [], review: [], rebased: 0 }
    documents.push(report)
    let record = original
    if (original.managed?.includes(tree)) report.status = 'already imported'
    else if (switching) {
      record = importedRecord(root, original, source, report, request.checkout)
      if (record !== original) imported++
    } else report.status = 'not imported'
    if (record.managed?.includes(tree))
      record = cleanedRecord(root, record, sourceText(root, source.text, record), report, tocMode, request.checkout)
    const removed = new Set(report.lines)
    report.retained = report.markers.filter(line => !removed.has(line))
    delete report.markers
    if (record !== original) changes.push(record)
    files.push({
      path,
      digest: source.digest,
      revision: original.revision,
      prepared: record.revision,
      lines: report.lines,
      edit: report.edit,
    })
  }
  const revision = contentID(
    JSON.stringify([
      request.state,
      before,
      settings,
      files.map(({ path, digest, revision, lines, edit }) => [path, digest, revision, lines, edit]),
    ]),
  )
  const result = {
    switching,
    roots,
    imported,
    documents,
    ...(tocMode ? { tocMode, blocks: documents.filter(row => row.edit).length } : {}),
    comments: tocMode ? 0 : documents.reduce((n, row) => n + row.lines.length, 0),
    review: documents.reduce((n, row) => n + row.review.length, 0),
  }
  if (request.action === 'shadow-clean-preview') return { ...result, revision }
  if (request.revision !== revision) throw Error(cleanupConflict)
  if (documents.some(row => row.conflicts)) throw Error('Resolve conflicts in the cleanup preview first.')
  for (const row of changes) store.setProof(shadowKey(row.path), row)
  return { before, settings, root, files, result }
}

// No history mutation here. Hold the annotation writer through publication,
// and the editor writer while comparing and replacing each document.
export function publishCleanup(history, store, { before, settings, root, files, result }) {
  if (realpathSync(dirname(dirname(history))) !== root) throw Error(cleanupConflict)
  for (const { path, digest, prepared } of files) {
    const file = shadowFile(root, path)
    const record = annotation(store, path)
    if (!file || record.revision !== prepared || sourceAt(root, file, record).digest !== digest) throw Error(cleanupConflict)
  }
  const path = checkSettings(root, before)
  if (result.switching && replaceFile(root, settingsPath, path, before, settings, false, false)) throw Error(cleanupConflict)
  if (!result.comments && !result.blocks) return result
  const db = openStore(join(dirname(history), 'documents.db'))
  try {
    for (const { path: file, digest, lines, edit } of files) {
      if (!lines.length && !edit) continue
      db.transactionSync(() => {
        checkSettings(root, settings)
        const current = document(db, root, { action: 'document-read', file, shadow: true })
        if (current.text === null || contentID(root + '\0' + current.text) !== digest) throw Error(cleanupConflict)
        const text = applyCleanup(current.text, lines, edit)
        if (!document(db, root, { action: 'document-write', file, revision: current.revision, text })) throw Error(cleanupConflict)
      })
    }
    return result
  } finally {
    db.close()
  }
}
