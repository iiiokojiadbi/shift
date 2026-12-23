import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'
import {
  FRESH_LOOKS,
  initialMap,
  mapCheckpoint,
  type Project,
  refreshDocs,
  renderSessionFiles,
  SESSION_FILES_VERSION,
  sessionFiles,
  staleLayout,
  taskCounts,
  withTaskCounts,
} from '../../../core/src/index'

const files = atom({ plugin: 'shift', key: 'files' } as const, null)
const countsPending = atom({ plugin: 'shift', key: 'countsPending' } as const, false)
const filesSession = atom({ plugin: 'shift', key: 'filesSession' } as const, null)
const looks = atom({ plugin: 'shift', key: 'looks' } as const, FRESH_LOOKS)

type Saved = { version?: number; countsPending?: boolean; files: string | null; checkpoint: ReturnType<typeof mapCheckpoint> }

export async function sessionKey($: EngineInterface): Promise<string> {
  return `${await $.session.id()} ${await $.session.root()}`
}

// A resume reuses the system section the model already had. A new history or a completed shift reads it anew.
// `refresh` false reads the files as they are and writes nothing: a session brought up to date mid-run with a project
// that already runs leaves its documents alone.
export async function loadFiles($: EngineInterface, project: Project, resume = true, refresh = true): Promise<void> {
  const session = await sessionKey($)
  await update($, filesSession, () => session)
  // A project without Shift — not started, or off — has no block to read and nothing to keep: what this session
  // stored is dropped, so that a project started later is not restored from the one it left.
  if (!project.settings.enabled) {
    await update($, files, () => null)
    await update($, looks, () => FRESH_LOOKS)
    await $.store.delete(`context:${session}`).catch(() => undefined)
    return
  }
  const saved = resume ? ((await $.store.get(`context:${session}`).catch(() => undefined)) as Saved | undefined) : undefined
  if (saved?.checkpoint.map && (await $.session.messages()).length) {
    const old = saved.version !== SESSION_FILES_VERSION
    const block = old ? renderSessionFiles(await sessionFiles(project, { refresh: false })) : saved.files
    await update($, files, () => block)
    await update($, countsPending, () => old || !!saved.countsPending)
    await update($, looks, () => ({ ...FRESH_LOOKS, ...saved.checkpoint }))
    if (old) await persistMap($)
    return
  }
  if (refresh && !resume && project.settings.enabled && !(await staleLayout(project))) await refreshDocs(project, { tocs: false })
  const loaded = await sessionFiles(project, { refresh: refresh && resume ? true : 'observe' })
  const map = await initialMap(project, loaded, resume ? saved?.checkpoint.map?.suggested : (await read($, looks)).map?.suggested)
  await update($, files, () => renderSessionFiles(loaded))
  await update($, countsPending, () => true)
  await update($, looks, current => ({ ...(resume ? FRESH_LOOKS : current), map, mapNotes: [] }))
  await persistMap($)
}

export async function countsNote($: EngineInterface, project: Project) {
  if (await read($, countsPending)) return ''
  return taskCounts(project)
}

// A wait can leave a long gap between the reset and the first model request.
export async function preparedFiles($: EngineInterface, project: Project): Promise<string | null> {
  if (await read($, countsPending)) {
    const counts = await taskCounts(project)
    await update($, countsPending, () => false)
    await update($, files, current => withTaskCounts(current, counts))
    await persistMap($)
  }
  return read($, files)
}

// The session's block is to be read again at the next prompt: a registration that failed after a start leaves it so.
export async function forgetSession($: EngineInterface): Promise<void> {
  await update($, filesSession, () => null)
}

export async function persistMap($: EngineInterface): Promise<void> {
  const session = await read($, filesSession)
  if (!session) return
  const checkpoint = mapCheckpoint(await read($, looks))
  const key = `context:${session}`
  // A full native store must not leave an older checkpoint eligible for the next resume.
  await $.store
    .set(key, { version: SESSION_FILES_VERSION, files: await read($, files), countsPending: await read($, countsPending), checkpoint })
    .catch(() => $.store.delete(key).catch(() => undefined))
}
