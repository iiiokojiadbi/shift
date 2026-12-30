import { SETTINGS } from '../layout'
import { ARCHIVE_DB } from '../project/archive'
import type { Project } from '../project/load'
import { parseSettings } from '../project/settings'

export const CHAT_NOTICE = 'Global chat. Other enabled projects can read the annotations you save here. Keep private details out of them.'

export const chatId = (id: string) => /^C#[1-9]\d{0,19}$/.test(id)

// A second root is for resolving annotation places only. Never construct a
// WorkingRecords view: its first read would fetch the board and other records.
export async function chatSource(p: Project): Promise<Project | 'self' | undefined> {
  const store = p.working?.disk ?? p.store
  if (!p.started || p.problem || !p.settings.enabled || !store.nativeRecords || !store.archive || !store.realPath) return
  const configured = await store.globalChat?.()
  if (!configured) return
  const [root, current] = await Promise.all([store.realPath(configured), store.realPath(p.root)])
  if (!root || !current) return
  if (root === current) return 'self'
  const db = root + '/' + ARCHIVE_DB
  const file = root + '/' + SETTINGS
  if ((await store.realPath(db)) !== db || (await store.realPath(file)) !== file) return
  const settingsText = await store.read(file)
  if (!settingsText) return
  const parsed = parseSettings(settingsText)
  if (typeof parsed === 'string' || !parsed.settings.enabled) return
  const skills = p.skills?.skills.filter(skill => skill.scope === 'global')
  return {
    root,
    store,
    settingsText,
    ...parsed,
    problem: null,
    started: true,
    ...(skills?.length && { skills: { skills, index: [], withheld: new Set<string>() } }),
  }
}
