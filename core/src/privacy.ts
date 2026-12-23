import { BOARD, DIR } from './layout'
import type { Project } from './project'
import { NOT_IGNORED } from './texts/prompts'

// Avoid writing the documentation map into another tool’s workspace at the same path.
export async function staleLayout({ store, root }: Project): Promise<string | null> {
  if ((await store.exists(`${root}/${DIR}/sessions`)) && !(await store.exists(`${root}/${BOARD}`))) {
    return `${DIR}/ here is the shift skill's: it has sessions/ and no board. Check the project root before using Shift here.`
  }

  return null
}

// Unless the owner lets the project commit them, the records stay out of its git: when they are not ignored, the mod
// adds them to the repository's own exclude file. The exclude file's path when it did; null when nothing was needed.
export async function keepRecordsOut(
  project: Project,
  documents: boolean | 'history' | 'upgrade' = false,
): Promise<{ excluded: string | null } | { deny: string }> {
  const { store, root } = project
  if (project.settings.commit && !documents) return { excluded: null }
  const db = documents === 'history' || documents === 'upgrade' ? 'history.db' : 'documents.db'
  const pattern = project.settings.commit ? `**/${DIR}/${db}*` : `${DIR}/`
  const check = async () => {
    if (!project.settings.commit) {
      const result = await store.git(root, ['check-ignore', '-q', pattern])
      if (documents !== 'upgrade' || result?.code !== 0) return result
      return store.git(root, ['check-ignore', '-q', `${DIR}/history.db.upgrade`])
    }
    for (const name of [
      db,
      `${db}-lock`,
      ...['-journal', '-wal', '-shm', '.stage-test', '.lmdb', '.bbolt'].map(suffix => db + suffix),
      ...(documents === 'upgrade' ? [`${db}.upgrade`] : []),
    ]) {
      const result = await store.git(root, ['check-ignore', '-q', `${DIR}/${name}`])
      if (result?.code !== 0) return result
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  const ignored = await check()
  if (ignored === null || ignored.code === 0) return { excluded: null }
  if (ignored.code !== 1) {
    const repo = await store.git(root, ['rev-parse', '--is-inside-work-tree'])
    // A broken repository and a directory outside Git can both exit 128. Adapters request C diagnostics.
    if (repo?.code === 0 && repo.stdout.trim() === 'false') return { excluded: null }
    if (repo?.stderr?.startsWith('fatal: not a git repository (or any ')) return { excluded: null }
    return { deny: NOT_IGNORED }
  }
  // git names it relative to the root, or absolute in a linked worktree.
  const found = await store.git(root, ['rev-parse', '--git-path', 'info/exclude'])
  const path = found === null || found.code !== 0 ? '' : found.stdout.trim()
  if (path === '') return { deny: NOT_IGNORED }
  const file = path.startsWith('/') ? path : `${root}/${path}`
  const existing = await store.read(file)
  if (existing === null && (await store.exists(file, 'checked').catch(() => true))) return { deny: NOT_IGNORED }
  const text = existing ?? ''
  if (text.split(/\r?\n/).includes(pattern)) return { deny: NOT_IGNORED }
  try {
    await store.write(file, `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${pattern}\n`, existing)
  } catch (error) {
    if ((await check())?.code === 0) return { excluded: null }
    return { deny: `${NOT_IGNORED} ${String(error)}` }
  }
  return (await check())?.code === 0 ? { excluded: file } : { deny: NOT_IGNORED }
}

// Readers must not modify a repository's ignore rules. Only populate the
// optional index when Git already excludes the cache and its sidecars.
export async function canCacheDocuments({ root, store }: Project, database = 'documents.db') {
  const paths = ['', '-journal', '-wal', '-shm', '.stage-test'].map(suffix => `${DIR}/${database}${suffix}`)
  const result = await store.git(root, ['check-ignore', '--', ...paths])
  if (result?.code === 0) {
    const ignored = new Set(result.stdout.trim().split(/\r?\n/))
    return paths.every(path => ignored.has(path))
  }
  return !!result?.stderr?.startsWith('fatal: not a git repository (or any ')
}
