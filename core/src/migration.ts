import { mapBounds } from './docs'
import { currentWorkProblem } from './flows'
import { checkGlossary } from './glossary'
import { BOARD, BOARD_KEY, DIR, GLOSSARY, KNOWLEDGE, logicalRecords, NAMES, OWNER, SHIFT_FILE, USER_KEY } from './layout'
import { frontmatter, sections } from './markdown'
import type { Project } from './project'
import { checkBoard, checkKnowledge, checkOwner } from './records'
import { archiveCall, hasArchive } from './saved'
import { readRecords } from './store'
import type { MigrationView } from './upgrade'

// Report sources, never their contents. The shared import view can differ from
// both the active session's letter and the records selected by [files].
export async function migrationInventory(project: Project) {
  const { root, settings, working } = project
  const disk = working?.disk ?? project.store
  const read = (path: string) => disk.read(`${root}/${path}`)
  const exists = (path: string) => disk.exists(`${root}/${path}`, 'checked')
  const view = (await hasArchive(project)) ? await archiveCall<MigrationView>(project, { action: 'working-list', key: 'migration' }) : null
  if (view && !view.format) throw Error('Reload the matching archive runtime before migration.')
  const shared = logicalRecords(view?.records ?? {})
  const rows = [
    view
      ? `Archive: ${view.format}${view.converted ? ' (converted from a legacy archive)' : ''}. Waiting letters: ${view.waiting}. Pending or unsettled shifts: ${view.pending}.`
      : 'No history archive yet.',
    `Records: ${settings.commit ? 'files' : 'internal by default'}. Documentation: ${settings.docs.shadow.length ? 'Shadow Docs' : settings.docs.dirs.length ? 'Managed' : 'Native'}.`,
  ]
  for (const dir of [DIR, KNOWLEDGE, `${DIR}/drafts`]) {
    if ((await disk.listing?.(`${root}/${dir}`)) === 'denied')
      rows.push(`Migration check incomplete: cannot list ${dir}. Preserve all sources.`)
  }
  const files = await disk.list(`${root}/${DIR}`, 'file')
  if (disk.userPath) rows.push(`Loose user record alias: ${disk.userPath}.`)
  else if (files.includes(USER_KEY) && files.includes(NAMES.owner))
    rows.push(`Both loose decision records exist. Review ${OWNER} and ${DIR}/${USER_KEY} before import.`)
  const looseBoard = disk.boardPath ?? BOARD
  const board = await project.store.read(`${root}/${BOARD}`)
  if (board && sections(board).has('Dead ends')) rows.push('Legacy board sections. Keep current goals, decisions and lessons.')
  if (looseBoard !== BOARD) rows.push(`Loose board alias: ${looseBoard}.`)
  else if (files.includes(BOARD_KEY) && files.includes(NAMES.board))
    rows.push(`Both loose board names: ${BOARD} and ${DIR}/${BOARD_KEY} ${compare(await read(BOARD), await read(`${DIR}/${BOARD_KEY}`))}.`)

  const looseKnowledge = (await disk.list(`${root}/${KNOWLEDGE}`, 'file')).filter(name => name.endsWith('.md'))
  const names = new Set([
    NAMES.board,
    NAMES.owner,
    NAMES.glossary,
    NAMES.shift,
    NAMES.letter,
    ...looseKnowledge.map(n => `knowledge/${n}`),
    ...Object.keys(shared),
  ])
  const imports: string[] = [],
    equal: string[] = [],
    differences: string[] = [],
    legacy: string[] = []
  for (const name of names) {
    const path = working?.path(name) ?? `${DIR}/${name}`
    const saved = shared[name]?.text
    const loose = (await exists(path)) ? await read(path) : undefined
    const external = path === GLOSSARY ? settings.files.glossary : path === OWNER ? settings.files.owner : undefined
    if (loose === null) rows.push(`Unreadable loose source: ${path}.`)
    if (external && external !== path) {
      const text = await read(external)
      const comparisons = [
        ...(loose !== undefined ? [`loose ${path} ${compare(text, loose)}`] : []),
        ...(saved !== undefined ? [`stored ${name} ${compare(text, saved)}`] : []),
      ]
      rows.push(
        `Configured ${name}: ${external}${text === null ? ' (missing or unreadable)' : ''}. ${comparisons.join(', ') || 'No internal copy'}.`,
      )
    }
    if (!working?.key(path)) {
      if (saved !== undefined) rows.push(`Stored ${name} is inactive under current file settings.`)
      else if (external === path && !settings.commit) rows.push(`${path} stays file-backed by configuration.`)
    } else if (loose != null && saved === undefined) imports.push(name)
    if (saved !== undefined && loose != null) (loose === saved ? equal : differences).push(name)
    if (name.startsWith('knowledge/')) {
      for (const body of new Set([saved, loose])) {
        if (body == null) continue
        const kind = frontmatter(body).get('kind')
        if (kind === 'glossary' || name === 'knowledge/glossary.md') {
          rows.push(`Merge terms from ${name} only after verifying the active glossary source. Preserve the original.`)
          break
        }
        if (kind && ['facts', 'lessons', 'traps'].includes(kind)) {
          legacy.push(name)
          break
        }
      }
    }
  }
  for (const [label, items] of [
    ['Loose import candidates', imports],
    ['Identical loose and stored copies', equal],
    ['Different loose and stored copies, reconcile first', differences],
    ['Older knowledge formats still supported', legacy],
  ] as const)
    if (items.length) rows.push(`${label}: ${items.join(', ')}.`)

  const inventory: string[] = []
  for (const name of ['TASKS.md', 'tasks', 'beads', 'shifts', 'briefs', 'archive']) {
    if (await exists(`${DIR}/${name}`)) inventory.push(`${DIR}/${name}`)
  }
  for (const path of ['.beads', 'backlog', 'docs/backlog.md']) if (await exists(path)) inventory.push(path)
  if (inventory.length) rows.push(`Review separately, preserve originals: ${inventory.join(', ')}.`)
  if ((await disk.list(`${root}/${DIR}/drafts`, 'file')).length) rows.push('Keep recoverable drafts in .shift/drafts/.')
  for (const path of [settings.files.owner, SHIFT_FILE]) {
    const text = await project.store.read(`${root}/${path}`)
    if (!text) continue
    const lines = text.split('\n')
    if (path === SHIFT_FILE) {
      const { start, end } = mapBounds(lines)
      if (start >= 0 && end >= start) lines.splice(start, end - start + 1)
    }
    if (/\b(?:beads|sbd|backlog(?:\.md)?|plane|tasks\.md)\b|\.shift\/tasks\//i.test(lines.join('\n')))
      rows.push(`Review possible tracker rules in ${path} before changing task tracking.`)
  }
  return rows
}

function compare(a: string | null, b: string | null) {
  return a === null || b === null ? 'cannot be compared' : a === b ? 'match' : 'differ'
}

// Format errors may quote a line or a heading. Keep those out of the inventory.
export async function migrationChecks(project: Project, rows: string[]) {
  const work = await readRecords(project)
  if (!work) return 'Missing board. Recover current goals and focus before shifting.'
  const { files } = project.settings
  if (checkBoard(work.board)) return 'Review the board format in the shift_guide() introduction.'
  if (checkGlossary(work.glossary, files.glossary))
    return `Review glossary format at ${files.glossary} with shift_guide(section="glossary").`
  const invalid = work.knowledge.filter(file => checkKnowledge(file)).map(file => file.name)
  if (invalid.length) return `Review knowledge format before import: ${invalid.join(', ')}.`
  if (checkOwner(work.owner) || (await currentWorkProblem(project, work)))
    return `Review ${files.owner} against shift_guide(section="user").`
  if (rows.some(row => /incomplete|unreadable/i.test(row))) return 'Resolve inaccessible sources before shifting.'
  return 'Active record formats pass. Verify the letter and compare sources before shifting.'
}
