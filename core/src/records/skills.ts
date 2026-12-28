import type { Project } from '../project/load'
import type { Annotation } from './annotations'

export type SkillFile = { name: string; file: string; scope: 'global' | 'project' }
export type SkillView = { skills: (SkillFile & { key: string })[]; notes: Annotation[]; withheld?: Set<string> }

export function skillLocation(p: Project, name: unknown, relative: unknown = 'SKILL.md') {
  const entries = p.skills?.skills.filter(item => item.name === name)
  if (
    entries?.length !== 1 ||
    typeof relative !== 'string' ||
    !relative ||
    relative.split('/').some(part => !part || part.startsWith('.')) ||
    /[\\:\p{Cc}]/u.test(relative)
  )
    throw Error('Choose one visible skill and a file inside it.')
  return '@skills/' + entries[0]!.key + '/' + relative
}
export function visibleSkill(p: Project, path: string) {
  const key = path.split('/')[1]
  return path.startsWith('@skills/') ? p.skills?.skills.find(row => row.key === key) : undefined
}

export function skillContext(view?: SkillView) {
  if (!view?.notes.length) return ''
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
export async function skillNotices(
  view: SkillView,
  before: SkillReceipt = {},
  summary?: (note: Annotation) => string,
  allowed?: (id: string, paths: string[]) => Promise<boolean>,
) {
  // Hiding a skill temporarily must not forget an accepted delivery.
  const next: SkillReceipt = { ...before }
  const updates: SkillUpdate[] = []
  const ids = new Set(view.notes.map(note => note.id))
  let used = 0
  let omitted = false
  const route = summary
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
    if (ids.has(id) || view.withheld?.has(id) || (allowed && !(await allowed(id, seen.paths)))) continue
    if (include({ id, paths: seen.paths, text: id + ' · skill annotation no longer available.' })) delete next[id]
  }
  for (const note of view.notes) {
    const paths = [...new Set(note.places.map(p => p.path))]
    const signature = JSON.stringify([note.revision, note.places.map(s => [s.state === 'moved' ? 'match' : s.state, s.check])])
    if (next[note.id]?.signature === signature) continue
    let text = summary ? summary(note) : skillContext({ ...view, notes: [note] })
    const last = next[note.id]
    if (last && note.origin && ['CLI', 'Main', 'Worker', 'Web'].includes(note.origin) && note.previous === JSON.parse(last.signature)[0])
      text += '\n' + note.id + ' edited ' + (['Main', 'Worker'].includes(note.origin) ? 'by ' : 'via ') + note.origin + '.'
    if (text.length + route.length + 2 > 4000) {
      const skill = view.skills.find(row => paths.some(path => path.startsWith('@skills/' + row.key + '/')))!
      text = note.id + ' · ' + skill.name + ' · read the full annotation with sft skill FILE using this skill’s listed file.'
    }
    if (include({ id: note.id, paths, text })) next[note.id] = { paths, signature }
  }
  if (omitted) updates.push({ id: '', paths: [], text: route })
  return { updates, text: updates.map(item => item.text).join('\n\n'), receipt: next }
}
