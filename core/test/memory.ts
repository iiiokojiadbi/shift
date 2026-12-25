import { EMPTY_BOARD } from '../src/layout'
import { loadProject, type Project } from '../src/project/load'
import type { Store } from '../src/project/store'
import { archiveFixture, emptyArchive } from './archive-fixture'

const ROOT = '/p'

// A project that started Shift keeps records; a seed without any is a project that never did.
export const started = (seed: Record<string, string> = {}): Record<string, string> => ({
  [`${ROOT}/.shift/board`]: EMPTY_BOARD,
  [`${ROOT}/.shift/settings.toml`]: 'schema_version = 4\n',
  ...seed,
})

// A store over a map of absolute paths to texts, for testing the core's flows without a harness.
export function memoryStore(seed: Record<string, string> = {}, ignored = true): Store & { files: Map<string, string> } {
  const files = new Map(Object.entries(seed))
  // Every write stamps its file anew, as a file's time does, whatever the text.
  const stamps = new Map<string, number>()
  let clock = 0
  const under = (path: string) => [...files.keys()].filter(key => key.startsWith(`${path}/`)).map(key => key.slice(path.length + 1))

  return {
    files,
    archive: async (root, stdin) => {
      const path = `${root}/.shift/history.db`
      const raw = files.get(path)
      const state = raw ? JSON.parse(raw) : emptyArchive()
      const request = JSON.parse(stdin)
      if (request.action === 'always-list')
        return JSON.stringify(Object.fromEntries(request.paths.map((file: string) => [file, files.get(root + '/' + file)])))
      const result = archiveFixture(state, stdin)
      if (state.entries.length || Object.keys(state.working ?? {}).length) files.set(path, JSON.stringify(state))
      return result
    },
    read: async path => files.get(path) ?? null,
    list: async (path, kind) => {
      const names = under(path)
        .filter(rest => rest.includes('/') === (kind === 'dir'))
        .map(rest => rest.split('/')[0] ?? rest)

      return [...new Set(names)].sort()
    },
    stamps: async path =>
      Object.fromEntries(
        under(path)
          .filter(rest => !rest.includes('/'))
          .map(name => [name, String(stamps.get(`${path}/${name}`) ?? 0)]),
      ),
    listing: async path => (files.has(path) || under(path).length > 0 ? 'ok' : 'missing'),
    // `null` is create-if-absent, as the file stores do; a text is the content the writer read.
    write: async (path, text, expected) => {
      if (expected !== undefined && (files.get(path) ?? null) !== expected)
        throw Object.assign(new Error('File changed during initialization.'), { code: 'EEXIST' })
      files.set(path, text)
      stamps.set(path, ++clock)
    },
    exists: async path => files.has(path) || under(path).length > 0,
    // check-ignore answers 0 when ignored and 1 when not; rev-parse names the exclude file from the root.
    git: async (_root, args) =>
      args[0] === 'check-ignore'
        ? { code: ignored || files.get(`${_root}/.git/info/exclude`)?.split('\n').includes('.shift/') ? 0 : 1, stdout: '' }
        : { code: 0, stdout: '.git/info/exclude\n' },
  }
}

// The project at `root` over a memory store, loaded as an operation of the mod loads it.
export async function memoryProject(
  seed: Record<string, string> = {},
  root = '/p',
  ignored = true,
): Promise<Project & { files: Map<string, string> }> {
  const store = memoryStore(
    Object.keys(seed).some(path => path.startsWith(root + '/.shift/') && /\/(board|letter|decisions|glossary|map|[^/]+\.md)$/.test(path))
      ? { [root + '/.shift/settings.toml']: 'schema_version = 4', ...seed }
      : seed,
    ignored,
  )

  return { ...(await loadProject(store, root)), files: store.files }
}
