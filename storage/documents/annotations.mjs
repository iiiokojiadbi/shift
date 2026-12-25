import { randomUUID } from 'node:crypto'
import { contentID } from '../records.mjs'
import { anchorIndex, shadowMode } from './anchors.mjs'
import { contents } from './files.mjs'

export const shadowKey = path => 'shadow:' + contentID(path)

export function annotation(store, path) {
  const saved = store?.proof?.(shadowKey(path))
  if (saved && saved.path !== path) throw Error('Invalid Shadow Docs record')
  return saved ?? { path, versions: [], revision: '' }
}

export function sourceAt(root, source, record) {
  const text = contents(source.file, source.stat)
  if (text === null) throw Error('Document removed')
  return sourceText(root, text, record)
}

export const sourceDigest = (root, text) => contentID(root + '\0' + text)

export function sourceText(root, text, record) {
  const digest = sourceDigest(root, text)
  const revision = 'a-' + contentID(JSON.stringify([record.path, digest, record.revision]))
  const current = record.versions.find(row => row.digest === digest)
  return { text, digest, revision, current }
}

// Prefer a snapshot of this exact version. Otherwise only the last local
// version may supply anchors. An empty version also records intentional removal.
export function binding(row) {
  return row.binding ?? contentID(JSON.stringify([row.source, row.anchor]))
}

export function navigation(root, record, source, inspection) {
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

export function previousHints({ hints }) {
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

// A preparation covers a single annotation snapshot and the source actually
// returned. No history of reads or copies of the document are needed.
function hintRevision(snapshot, scope) {
  return 'h-' + contentID(JSON.stringify([snapshot.revision, snapshot.digest, scope])) + scope
}

export function prepareHints(snapshot, { hints, anchors, positions }, { sections, allowLarge, descriptionOnly }) {
  if (descriptionOnly) {
    if (sections || allowLarge) throw Error('Prepare a description separately from sections.')
    return { revision: hintRevision(snapshot, ':description'), descriptionOnly: true }
  }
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

export function checkedScope(snapshot, revision) {
  if (revision === snapshot.revision) return
  if (typeof revision !== 'string' || !revision.startsWith('h-'))
    throw Object.assign(Error('Revision conflict: reread the document and inspect its annotations again.'), { code: 'HINT_CONFLICT' })
  const [token, ...ranges] = revision.split(':')
  if (revision !== hintRevision(snapshot, revision.slice(token.length)))
    throw Object.assign(Error('Revision conflict: prepare the current source again before saving hints.'), { code: 'HINT_CONFLICT' })
  if (ranges.length === 1 && ranges[0] === 'description') return { descriptionOnly: true }
  // No scope suffix means the entire file was returned.
  return { ranges: ranges.length ? ranges.map(range => range.split('-').map(Number)) : undefined }
}

// Legacy hints without anchors are verified only on their original text.
// Saving a sibling must not make the new digest proof of a match.
export function retainedHints(saved, hints) {
  const pending = new Set(hints.reviews?.map(row => row.title))
  return {
    description: hints.description,
    sections: saved.sections.map(row => (!row.anchor && pending.has(row.title) ? { ...row, pending: true } : row)),
  }
}

export function pendingDescription(saved, descriptionSource) {
  return { descriptionPending: true, previousDescription: saved.previousDescription ?? saved.description, descriptionSource }
}

// Validate the entire selection before replacing one version. Unselected
// hints retain their old anchors and any pending description stays private.
export function confirmHints(selection, { hints, saved, anchors, descriptionSource }, digest) {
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

export function localAdvice(record, tree) {
  return record.versions.some(row => row.tree === tree) || record.selection?.tree === tree || record.managed?.includes(tree)
}
