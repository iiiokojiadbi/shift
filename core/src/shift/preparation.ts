import { measuredThreshold } from '../context/hint'
import { pendingLinks } from '../context/link-notices'
import type { MapUpdate } from '../context/map-reads'
import { reviewTargets } from '../context/suggestions'
import { reviewFocus } from '../context/tasks'
import { workerAccess } from '../documents/access'
import { mapInventory } from '../documents/entries'
import { shadowInventory } from '../documents/scan'
import { BOARD, EMPTY_BOARD, KNOWLEDGE, knowledgeGroup } from '../layout'
import type { Project } from '../project/load'
import { pendingAnnotations } from '../records/annotations'
import { sourceInventory } from '../records/mechanisms'
import { recordLabel } from '../records/names'
import { preparedLetter } from '../texts/doctrine'
import { missingDescriptions, PREPARE_REVIEW, remainingAdvice } from '../texts/preparation'
import type { Reading } from '../types'

async function documents(p: Project, inventorySnapshot?: Awaited<ReturnType<typeof shadowInventory>>) {
  const { docs } = p.settings
  if (!docs.sources.length) return 'Documents: no mapped sources.'
  if (!inventorySnapshot) return 'Document check unavailable.'
  const { snapshot: index, assets } = inventorySnapshot
  const inventory = await mapInventory(p, assets)
  let count = 0,
    missing = 0,
    descriptions = 0,
    sections = 0,
    unavailable = 0
  const pending: string[] = []
  for (const [path, { hints, shape }] of Object.entries(index)) {
    count++
    if (!shape) {
      unavailable++
      continue
    }
    const reviews = hints?.reviews ?? []
    if (reviews.length) pending.push(path)
    const description = reviews.some(row => !row.title)
    if (description) descriptions++
    else if (!hints?.description) missing++
    sections += reviews.length - Number(description)
  }
  const targets = await reviewTargets(p, index, pending)
  return [
    `Documents: ${count}${unavailable ? ` (${unavailable} unavailable). Counts below cover readable documents only` : ''}.`,
    unavailable && unavailable === count
      ? 'Descriptions and review counts unavailable.'
      : `${missingDescriptions(missing)}\nReview: ${pending.length} documents, ${descriptions} descriptions, ${sections} named passages.`,
    assets.length && `Assets: ${assets.length} · ${inventory.individual} individual · ${inventory.covered} covered by folder.`,
    `Assets without descriptions: ${inventory.unsigned} in ${inventory.unsignedFolders} ${inventory.unsignedFolders === 1 ? 'folder' : 'folders'}.`,
    targets && `${targets}\nUse doc_outline for details. Check the current passage before keeping advice.`,
  ]
    .filter(Boolean)
    .join('\n')
}

async function knowledge(p: Project) {
  const counts = { runbook: 0, experience: 0, mechanism: 0 }
  const visible = workerAccess(p)
  if ((await p.store.listing?.(`${p.root}/${KNOWLEDGE}`)) === 'denied') return 'Knowledge count unavailable.'
  for (const name of await p.store.list(`${p.root}/${KNOWLEDGE}`, 'file')) {
    const group = knowledgeGroup(name)
    if (group && (await visible(`${KNOWLEDGE}/${name}`))) counts[group]++
  }
  return `Knowledge: ${counts.runbook} runbooks, ${counts.experience} experience records, ${counts.mechanism} mechanisms.`
}

async function sources(p: Project) {
  if (!p.store.nativeRecords) return ''
  const rows = await sourceInventory(p, [], false)
  if (!rows.length) return ''
  const changed = new Set<string>(),
    unavailable = new Set<string>()
  const checks = new Set<string>()
  const unmeasured = new Set<string>()
  let broken = 0
  let unverified = 0
  let measured = false
  for (const row of rows) {
    broken += row.sources.filter(s => s.routeOnly && s.state !== 'route').length
    if (row.state === 'match') {
      measured = true
      continue
    }
    if (row.state === 'unverified') unverified++
    checks.add(recordLabel(row.path))
    for (const source of row.sources) {
      if (source.routeOnly) continue
      if (source.state === 'unverified') {
        unmeasured.add(source.path)
        continue
      }
      measured = true
      if (source.state === 'unavailable') unavailable.add(source.path)
      else if (source.state !== 'match' && source.state !== 'moved') changed.add(source.path)
    }
  }
  const focus = [...checks].slice(0, 3).join(', ')
  const counts = `${changed.size} changed, ${unavailable.size} unavailable.`
  const summary = unmeasured.size
    ? `Unmeasured source paths: ${unmeasured.size}.${measured ? ` Measured sources only: ${counts}` : ''}`
    : `Sources: ${counts}`
  const review = rows.filter(row => row.state === 'review').length
  return `Source checks: ${rows.length} bindings, ${checks.size} records to check, ${review} to recheck, ${unverified} unverified bindings. ${summary}${broken ? ' Unavailable code routes: ' + broken + '.' : ''}${focus ? ` Start with ${focus}.` : ''}`
}

// Only an explicit preparation inspects the project. It cannot accept a shift,
// advance an observer, change a hint or confirm an explanation.
export async function prepareShift(p: Project, reading?: () => Promise<Reading>, update?: MapUpdate, canContinue = true) {
  const sample = await reading?.().catch(() => undefined)
  const threshold = sample && measuredThreshold(sample.window, sample.threshold ?? undefined)
  const tokens = sample?.tokens
  const remaining =
    threshold !== undefined && tokens !== undefined && Number.isFinite(tokens) && tokens >= 0
      ? Math.max(0, Math.floor(threshold - tokens))
      : undefined
  const lines = ['Shift preparation only. No shift requested.', remaining === undefined ? '' : remainingAdvice(remaining)]
  if (p.problem) lines.push('Check project settings before reviewing records.')
  else {
    const board = await p.store.read(`${p.root}/${BOARD}`).catch(() => null)
    lines.push(`Board: ${board === null ? 'missing or unavailable' : board.trim() === EMPTY_BOARD.trim() ? 'empty' : 'present'}.`)
    if (board) lines.push(await reviewFocus(p, board))
    const inventory = p.settings.docs.sources.length ? await shadowInventory(p, 'review').catch(() => undefined) : undefined
    lines.push(await documents(p, inventory).catch(() => 'Document check unavailable.'))
    const links = await pendingLinks(p, inventory?.snapshot, update).catch(() => 'Knowledge link check unavailable.')
    if (links) lines.push(links)
    const pending = await pendingAnnotations(p).catch(() => null)
    if (pending !== '') lines.push(pending ?? 'Annotation check unavailable.')
    lines.push(await knowledge(p).catch(() => 'Knowledge count unavailable.'))
    lines.push(await sources(p).catch(() => 'Source check unavailable.'))
  }
  return [...lines, PREPARE_REVIEW, preparedLetter(canContinue)].filter(Boolean).join('\n')
}
