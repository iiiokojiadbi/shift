// Generated from core/src by scripts/sync-core.ts — edit the source, not this copy.
import { BOARD, DIR, NAMES } from './layout'
import { keepRecordsOut } from './privacy'
import type { Project } from './project'
import { archiveCall, hasArchive } from './saved'
import type { CurrentRecord } from './working'

export type MigrationView = {
  format: 'bbolt' | 'LMDB'
  converted: boolean
  records: Record<string, CurrentRecord>
  waiting: number
  pending: number
}

// A receipt in the archive itself would convert bbolt before the agent can check the backup.
export const UPGRADE_MARK = 'history.db.upgrade'
const queued = 'review-v1\n'
const delivered = 'offered-v1\n'

export async function queueUpgrade(project: Project, oldSettings: boolean) {
  if (!project.settings.enabled || !project.store.nativeRecords || project.problem) return
  const { store, root, working } = project
  const path = `${root}/${DIR}/${UPGRADE_MARK}`
  if (await store.exists(path, 'checked')) return
  const loose = working?.disk ?? store
  let upgrade = oldSettings && (await loose.exists(`${root}/${BOARD}`))
  if (!upgrade && (await hasArchive(project))) {
    if (working) {
      const records = await working.all()
      upgrade = working.upgrade || (oldSettings && !!records[NAMES.board])
    } else {
      upgrade = (await archiveCall<boolean>(project, { action: 'working-list', key: 'upgrade' })) === true
    }
  }
  if (!upgrade) return
  const kept = await keepRecordsOut(project, 'upgrade')
  if ('deny' in kept) throw Error(kept.deny)
  await store.write(path, queued, null)
  project.upgradeMark = true
}

export async function upgradeOffer(project: Project) {
  if (!project.upgradeMark || !project.settings.enabled || project.problem) return
  const path = `${project.root}/${DIR}/${UPGRADE_MARK}`
  const { store } = project
  if (store.realPath && (await store.realPath(path)) !== `${await store.realPath(project.root)}/${DIR}/${UPGRADE_MARK}`) return
  if ((await store.read(path)) !== queued) return
  return async () => {
    await store.write(path, delivered, queued)
    project.upgradeMark = false
    return true
  }
}
