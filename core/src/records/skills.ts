import type { Project } from '../project/load'
import type { AnnotationEntry } from './annotations'

export type SkillFile = { name: string; file: string; scope: 'global' | 'project' }
export type SkillView = { skills: (SkillFile & { key: string })[]; index: AnnotationEntry[]; withheld: Set<string> }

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
