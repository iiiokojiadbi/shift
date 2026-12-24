import { join } from 'node:path'
import { protectBackup, recordName, recordProblem, storageName } from '../project.mjs'
import { backup, runtime } from '../storage/backup.mjs'

export async function restoreBackup([source, target, id]) {
  const { restore } = await import(new URL('backup/restore.mjs', runtime))
  if (!source.trim() || !target.trim()) throw Error('Supply a repository and destination')
  return restore(source, target, id, protectBackup)
}
export async function backupCommand(project, key, args, values) {
  const dir = join(project.root, '.shift')
  const [id, requested] = args
  switch (key) {
    case 'backup status':
      return backup.report(dir)
    case 'backup log':
      return backup.history(dir)
    case 'backup diff':
      return backup.diff(dir, id)
    case 'backup enable': {
      const records = await project.working?.all()
      if (project.settings.commit || !records?.['BOARD.md'] || !project.working.key(project.settings.files.owner))
        throw Error('Backup requires internal records. Review shift_setup(section="migration") before importing.')
      await protectBackup(project.root)
      return backup.enable(dir, values)
    }
    case 'backup remote':
      return backup.configure(dir, id)
    case 'backup disable':
      return backup.configure(dir, null)
    case 'backup sync':
      return backup.sync(dir)
    case 'backup read': {
      const label = recordName(id)
      const current = (await project.working?.all())?.[label]
      if (!current || !project.working.key(project.working.path(label)) || label === 'letter.md')
        throw Error('Expected an internal project record')
      return { name: label, revision: current.revision, text: current.text }
    }
    case 'backup revert': {
      const name = recordName(requested)
      const text = backup.previous(dir, id, name === 'USER.md' ? storageName(name) : name)
      const current = (await project.working?.all())?.[name]
      if (!current || !project.working.key(project.working.path(name))) throw Error('Expected an existing internal record')
      if (!values.revision || current.revision !== values.revision)
        throw Error('Revision conflict. Reread the whole record and review the change.')
      const error = recordProblem(name, text)
      if (error) throw Error(error)
      const result = await project.working.put({ [name]: { revision: current.revision, text } }, undefined, 'CLI')
      return { name, revision: result[name].revision }
    }
  }
}
