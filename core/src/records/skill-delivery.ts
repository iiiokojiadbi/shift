import type { Project } from '../project/load'
import { annotationRows, attachSkills, globalRows, placeReader } from './annotation-reader'
import { type Annotation, annotationLine, type AnnotationSummary } from './annotations'
import { type SkillFile, type SkillView, visibleSkill } from './skills'

type Note = Annotation | AnnotationSummary
type Context = Pick<SkillView, 'skills'> & { notes: Annotation[] }

function skillContext(view: Context) {
  if (!view.notes.length) return ''
  return [
    'Shift · skill annotations',
    ...view.notes.map(note => {
      const key = note.places[0]?.path.split('/')[1]
      const name = view.skills.find(row => row.key === key)?.name
      const pending = note.places.some(
        place => !['match', 'moved', 'route'].includes(place.state) || (!place.routeOnly && place.check !== 'match'),
      )
      return name + ' · ' + note.id + (pending ? ' · review before use' : '') + '\n' + note.text
    }),
  ].join('\n\n')
}

// Save only what the host admitted on this branch. The remaining rows
// stay eligible even if an earlier batch reached the input budget.
export type SkillReceipt = Record<string, { paths: string[]; signature: string }>
export type SkillUpdate = { id: string; paths: string[]; text: string }
type Access = (id: string, paths: string[]) => Promise<boolean>

async function offer(p: Project, view: SkillView, notes: Note[], allowed: Access, before: SkillReceipt = {}) {
  // Hiding a skill temporarily must not forget an accepted delivery.
  const next: SkillReceipt = { ...before }
  const updates: SkillUpdate[] = []
  const ids = new Set(notes.map(note => note.id))
  let used = 0
  let omitted = false
  const route = p.started
    ? 'Read the remaining entries with shift_read(annotation="annotations").'
    : 'Use sft skill FILE with the listed skill file to inspect further notes.'
  const include = (row: SkillUpdate) => {
    const size = row.text.length + 2
    if (used + size + route.length > 4000) {
      omitted = true
      return false
    }
    used += size
    updates.push(row)
    return true
  }
  for (const [id, seen] of Object.entries(before)) {
    if (ids.has(id) || !(await allowed(id, seen.paths))) continue
    if (include({ id, paths: seen.paths, text: id + ' · skill annotation no longer available.' })) delete next[id]
  }
  for (const note of notes) {
    const paths = [...new Set(note.places.map(p => p.path))]
    const signature = JSON.stringify([note.revision, note.places.map(s => [s.state === 'moved' ? 'match' : s.state, s.check])])
    if (next[note.id]?.signature === signature) continue
    let text = 'caption' in note ? annotationLine(p, note) : skillContext({ skills: view.skills, notes: [note] })
    const last = next[note.id]
    if (last && note.origin && ['CLI', 'Main', 'Worker', 'Web'].includes(note.origin) && note.previous === JSON.parse(last.signature)[0])
      text += '\n' + note.id + ' edited ' + (['Main', 'Worker'].includes(note.origin) ? 'by ' : 'via ') + note.origin + '.'
    if (text.length + route.length + 2 > 4000) {
      const skill = view.skills.find(row => paths.some(path => path.startsWith('@skills/' + row.key + '/')))!
      text = note.id + ' · ' + skill.name + ' · read the full annotation with sft skill FILE using this skill’s listed file.'
    }
    if (include({ id: note.id, paths, text })) next[note.id] = { paths, signature }
  }
  if (!updates.length) return
  if (omitted) updates.push({ id: '', paths: [], text: route })
  return { updates, text: updates.map(item => item.text).join('\n\n'), receipt: next }
}

// Resolve additions outside the cached session block. The adapter supplies
// the files this host actually exposed, then persists an offer only on admission.
export async function skillDelivery(project: Project, files: readonly SkillFile[]) {
  const p = { ...project }
  await attachSkills(p, files)
  const view = p.skills
  if (!view) return
  const notes = await deliveryRows(p).catch(() => undefined)
  if (!notes) return

  // A saved caption may refer to a file which has since been detached.
  // Replaying it requires access to both the old and current selections.
  const readable = placeReader(p)
  const allowed: Access = async (id, paths) => {
    if (view.withheld.has(id)) return false
    if (!id) return !!notes.length
    if (id.startsWith('G#') && paths.some(path => visibleSkill(p, path)?.scope !== 'global')) return false
    return readable(paths)
  }
  return {
    offer: (before?: SkillReceipt) => offer(p, view, notes, allowed, before),
    async replay(updates: readonly SkillUpdate[]) {
      const lines = []
      for (const row of updates) if (await allowed(row.id, row.paths)) lines.push(row.text)
      return lines.join('\n\n')
    },
  }
}

async function deliveryRows(p: Project): Promise<Note[]> {
  if (!p.started) return globalRows(p, { projection: 'full' })
  const query = { projection: 'summary', filter: { skills: true } } as const
  return [...(await globalRows(p, query)), ...(await annotationRows(p, query))]
}

// Some hosts disclose a path only when the skill is actually opened.
export async function openedSkill(p: Project, entry: SkillFile) {
  await attachSkills(p, [entry])
  if (!p.skills) return ''
  const notes = await globalRows(p, { projection: 'full' })
  const local = await annotationRows(p, { projection: 'full', filter: { skills: true } })
  const shared = skillContext({ skills: p.skills.skills, notes })
  return [shared, ...local.map(row => annotationLine(p, row) + '\n' + row.text)].filter(Boolean).join('\n\n')
}
