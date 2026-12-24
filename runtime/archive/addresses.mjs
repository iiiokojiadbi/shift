import { textFingerprint } from './anchors.mjs'
import { absentAddress, knowledgeContents } from './document-files.mjs'
import { currentDocumentStamp } from './documents.mjs'
// The private registry survives a document-cache rebuild. A reader proposes
// only the rows it will deliver. Compare and publish the whole batch once.
import { contentID } from './records.mjs'

const key = path => 'address:' + contentID(path)

export function addressOperation(history, store, request) {
  const version = store?.proof('meta:addresses') ?? { high: 0, revision: 0 }
  if (request.action === 'address-view') {
    const paths = new Set(request.paths ?? [])
    for (const number of request.numbers ?? []) {
      const path = store?.proof('address-file:' + number)
      if (path) paths.add(path)
    }
    const rows = []
    for (const path of paths) {
      const row = store?.proof(key(path))
      if (row && row.path !== path) throw Error('Invalid address registry')
      if (row) rows.push(row)
    }
    const absent = []
    if (request.scan && store)
      for (const { key, value: path } of store.addressFiles()) {
        if (!paths.has(path) && absentAddress(history, store, path, request.diskKnowledge))
          absent.push([path, Number(key.slice('address-file:'.length))])
      }
    return { ...version, rows, absent }
  }
  if (version.revision !== request.revision) return 'retry'
  let high = version.high
  for (const row of request.rows) {
    const prior = store.proof(key(row.path))
    if (!Number.isSafeInteger(row.number) || row.number <= 0 || !Array.isArray(row.slots)) throw Error('Invalid address record')
    if (row.deleted) continue
    if (row.path.startsWith('.shift/knowledge/')) {
      if (row.record) {
        if (store.working.get(row.path.slice(7))?.revision !== row.record) return 'stale'
      } else {
        const body = knowledgeContents(history, row.path)
        if (body === null || textFingerprint(body) !== row.diskHash) return 'stale'
      }
    } else if (!row.stamp || row.stamp !== currentDocumentStamp(history, store, row.path)) return 'stale'
    if (prior?.number !== row.number) {
      if (row.number <= high || (prior && !prior.deleted)) throw Error('Address already assigned')
      high = row.number
    }
  }
  let changed = false
  for (const { stamp: _stamp, record: _record, diskHash: _hash, ...row } of request.rows) {
    if (row.deleted) {
      const prior = store.proof(key(row.path))
      if (!prior || prior.deleted || prior.number !== row.number || !absentAddress(history, store, row.path, request.diskKnowledge))
        continue
      store.dropAddress(row.number)
    }
    changed = true
    if (row.number > version.high) store.setProof('address-file:' + row.number, row.path)
    store.setProof(key(row.path), row)
  }
  if (changed) store.setProof('meta:addresses', { high, revision: version.revision + 1 })
  return 'saved'
}
