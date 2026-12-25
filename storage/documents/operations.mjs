import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { contentID } from '../records.mjs'
import { openStore } from '../store.mjs'
import {
  annotation,
  checkedScope,
  confirmHints,
  navigation,
  pendingDescription,
  prepareHints,
  previousHints,
  retainedHints,
  shadowKey,
  sourceAt,
  sourceDigest,
  sourceText,
} from './annotations.mjs'
import { documentCheckout, retireMissing } from './checkout.mjs'
import { checkSettings, document, physical, shadowFile } from './files.mjs'
import { importManaged, prepareCleanup } from './migration.mjs'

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
  if (preparation?.descriptionOnly) {
    const edits = r.hints ?? [r]
    if (r.action !== 'shadow-annotate' || edits.length !== 1 || edits[0]?.section !== '' || edits[0].lines)
      throw Error('This revision can only change the file description. Prepare with sections or full=true for passages.')
  }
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
      if (scope && value) throw Error('Prepare with path alone for a description or full=true to include the whole file.')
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

export function currentDocumentStamp(history, store, path) {
  const root = realpathSync(dirname(dirname(history)))
  const source = shadowFile(root, path)
  return source && source.stamp + '#' + annotation(store, path).revision
}
