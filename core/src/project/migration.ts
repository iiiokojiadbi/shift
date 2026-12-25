import { GLOSSARY } from '../layout'
import { checkGlossary } from '../records/glossary'
import { checkBoard, checkDecisions, checkKnowledge } from '../records/validation'
import { workingCall } from '../records/working'
import { hasArchive } from './archive'
import type { Project } from './load'
import { readRecords } from './store'

// Report status without quoting private record contents.
export async function migrationInventory(project: Project) {
  const { settings } = project
  const view = (await hasArchive(project)) ? await workingCall(project, { action: 'working-list', key: 'migration' }) : null
  if (view && !view.format) throw Error('Reload the matching archive runtime before migration.')
  const rows = [
    view
      ? `Archive: ${view.format}${view.converted ? ' (converted from a legacy archive)' : ''}. Waiting letters: ${view.waiting}. Pending or unsettled shifts: ${view.pending}.`
      : 'No history archive yet.',
    `Records: SQLite. Documentation: ${settings.docs.sources.length ? 'Shadow Docs' : 'No sources'}.`,
  ]
  return rows
}

// Format errors may quote a line or a heading. Keep those out of the inventory.
export async function migrationChecks(project: Project, rows: string[]) {
  const work = await readRecords(project)
  if (!work) return 'Missing board. Recover current goals and focus before shifting.'

  if (checkBoard(work.board)) return 'Review the board format in the shift_guide() introduction.'
  if (checkGlossary(work.glossary, GLOSSARY)) return `Review glossary format in glossary with shift_guide().`
  const invalid = work.knowledge.filter(file => checkKnowledge(file)).map(file => file.name)
  if (invalid.length) return `Review knowledge format before shifting: ${invalid.join(', ')}.`
  if (checkDecisions(work.decisions)) return `Review decisions against shift_guide().`
  if (rows.some(row => /incomplete|unreadable/i.test(row))) return 'Resolve inaccessible sources before shifting.'
  return 'Active record formats pass. Verify the letter and compare sources before shifting.'
}
