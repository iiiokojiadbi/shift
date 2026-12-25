import { BOARD, BOARD_KEY, DIR, EMPTY_BOARD, GLOSSARY, KINDS, KNOWLEDGE, NAMES, OWNER, SETTINGS, USER_KEY } from '../layout'
import { basename, isInside, normalize } from '../paths'
import { WorkingRecords } from '../records/working'
import { FIRST_DECISION, OFF_START } from '../texts/prompts'
import { ARCHIVE_DB, archiveCall } from './archive'
import { keepRecordsOut, staleLayout } from './privacy'
import { DEFAULT_SETTINGS, type ParsedSettings, parseSettings, projectGlossarySettings, type Settings, settingsDocument } from './settings'
import { legacyRecordStore, type Store } from './store'

// One project as an operation of the mod sees it: its files and its settings, read once when the operation starts.
// A load error disables the project until a fresh load succeeds.
export type Project = {
  actor?: string | undefined
  // Some hosts scope delivery receipts to a branch or a particular accepted shift.
  deliveryKey?: string
  working?: Pick<WorkingRecords, keyof WorkingRecords>
  store: Store
  root: string
  settings: Settings
  // What is wrong with settings.toml; null when it parses or there is none.
  problem: string | null
  // settings.toml as the owner wrote it, null without one: a shift snapshots it.
  settingsText: string | null
  // The keys the file sets itself; the rest are at their defaults.
  set: ReadonlySet<string>
  // false in a project that never started Shift: nothing of the mod's is there, and nothing is written or told until
  // the owner asks for it. Such a project reads as off, with the defaults.
  started: boolean
}

// The files of `.shift/` that make a project started: a record, or the native archive. Folders — `bin/`, `beads/`,
// another tool's `sessions/`, or a folder named like a record — are not records.
const RECORD_FILES = [NAMES.board, NAMES.letter, NAMES.owner, USER_KEY, NAMES.glossary, NAMES.shift, basename(ARCHIVE_DB)]
const KIND_FILES = Object.keys(KINDS).map(kind => `${kind}.md`)

// Whether a path is a file that can be read: a folder of the same name is not one.
async function readable(store: Store, path: string): Promise<boolean> {
  return (await store.read(path).catch(() => null)) !== null
}

// Whether the project keeps anything of Shift's. One listing of the folder tells; a folder that exists but lists no
// file — unreadable, or holding only folders — is read file by file, so that a record that is there still counts.
async function hasRecords(store: Store, root: string, listed: Record<string, string> | null): Promise<boolean> {
  if (await store.exists(`${root}/${ARCHIVE_DB}/data.mdb`)) return true
  const dir = `${root}/${DIR}`
  if (listed === null || (Object.keys(listed).length === 0 && (await store.exists(dir).catch(() => false)))) {
    if ((await Promise.all(RECORD_FILES.map(name => readable(store, `${dir}/${name}`)))).some(Boolean)) return true
  } else if (RECORD_FILES.some(name => Object.hasOwn(listed, name))) return true
  const knowledge = `${root}/${KNOWLEDGE}`
  const files = await store.list(knowledge, 'file').catch(() => [])
  if (files.some(name => name.endsWith('.md') && name.length > 3)) return true
  // A knowledge folder that cannot be listed may hold knowledge: the project counts as started.
  if ((await store.listing?.(knowledge)) === 'denied') return true

  return files.length === 0 && (await store.exists(knowledge).catch(() => false))
    ? (await Promise.all(KIND_FILES.map(name => readable(store, `${knowledge}/${name}`)))).some(Boolean)
    : false
}

// `lifecycle` says what the caller may write: `'start'` is a session's start, which checks existing projects and
// never starts a new one; `'init'` is the owner's word to start Shift in a project that has none. Every other load is read-only.
export async function loadProject(
  store: Store,
  root: string,
  actor?: string,
  letterSession = actor,
  lifecycle?: 'start' | 'init',
): Promise<Project> {
  const path = `${root}/${SETTINGS}`
  const project = (text: string | null, parsed: ParsedSettings | string): Project => {
    const problem = typeof parsed === 'string' ? parsed : null
    const p: Project = {
      store,
      root,
      actor,
      settingsText: text,
      problem,
      settings: typeof parsed === 'string' ? { ...DEFAULT_SETTINGS, enabled: false } : parsed.settings,
      set: typeof parsed === 'string' ? new Set() : parsed.set,
      started: true,
    }
    if (!problem && store.nativeRecords && p.settings.enabled && !p.settings.commit) {
      p.working = new WorkingRecords(p, store, letterSession ?? '')
      p.store = p.working.store()
    }
    const records = p.store
    const glossary = p.settings.files.glossary
    p.store = {
      ...records,
      read: async path => {
        if (store.nativeRecords && glossary !== GLOSSARY && path === `${root}/${glossary}`) {
          if (!(await records.exists(path))) return null
          return archiveCall<string | null>(p, { action: 'glossary-read', file: glossary }).catch(() => null)
        }
        return records.read(path)
      },
    }
    return p
  }
  let source = await store.read(path)
  if (source === null) {
    try {
      if (await store.exists(path, 'checked')) {
        // Another writer's start may have created it between the two reads: a file to read, not one that cannot be.
        const created = await store.read(path)
        if (created === null) return project(null, `Cannot read ${SETTINGS}.`)
        source = created
      }
    } catch (error) {
      return project(null, `Cannot read ${SETTINGS}: ${String(error)}`)
    }
  }
  // Classified from what was read last: a project with no record and no settings, or settings that are nothing but
  // the defaults, has not started Shift.
  const dir = `${root}/${DIR}`
  const listed = await store.stamps(dir).catch(() => null)
  const looseBoard =
    listed && Object.keys(listed).length
      ? Object.hasOwn(listed, BOARD_KEY) && !Object.hasOwn(listed, NAMES.board)
      : (await readable(store, `${dir}/${BOARD_KEY}`)) && !(await store.exists(`${root}/${BOARD}`))
  const looseUser =
    listed && Object.keys(listed).length
      ? Object.hasOwn(listed, USER_KEY) && !Object.hasOwn(listed, NAMES.owner)
      : (await readable(store, `${dir}/${USER_KEY}`)) && !(await store.exists(`${root}/${OWNER}`))
  const configured = looseUser ? parseSettings(source ?? '') : null
  const aliasUser =
    looseUser &&
    !(configured && typeof configured !== 'string' && (configured.set.has('files.owner') || configured.settings.files.owner !== OWNER))
  if (looseBoard || aliasUser) store = legacyRecordStore(store, root, looseBoard, aliasUser)
  const cold = !looseBoard && !(await hasRecords(store, root, listed)) && (source === null || !source.trim())
  if (lifecycle !== 'init' && cold)
    return {
      store,
      root,
      actor,
      settingsText: source,
      problem: null,
      settings: { ...DEFAULT_SETTINGS, enabled: false },
      set: new Set(),
      started: false,
    }
  // A start initializes only what is cold. A project with records, with settings of the owner's, with settings that
  // need them or with Shift turned off is returned as it is: a start writes nothing in it.
  if (lifecycle === 'init' && cold) return { ...project(source, { settings: DEFAULT_SETTINGS, set: new Set() }), started: false }
  return project(source, parseSettings(source ?? ''))
}

// Whether the project has a board: an internal record, or a file in `.shift/`. It need not be readable to be there.
async function hasBoard(project: Project): Promise<boolean> {
  if (project.working && Object.hasOwn(await project.working.all(), NAMES.board)) return true
  const files = await project.store.stamps(`${project.root}/${DIR}`).catch(() => null)
  // The listing tells of a board that cannot be read; where it shows none, the board is read by its name: a folder
  // that may not be listed answers as an empty one.
  if (files !== null && Object.hasOwn(files, NAMES.board)) return true

  return readable(project.store, `${project.root}/${BOARD}`)
}

// What a start may do about a project it has just read, or null when it may go on and create the board.
async function plan(
  now: Project,
): Promise<{ deny: string } | { project: Project; created: false } | { project: Project; noBoard: true } | null> {
  const foreign = await staleLayout(now)
  if (foreign !== null) return { deny: foreign }
  if (now.problem !== null) return { deny: now.problem }
  if (now.started && !now.settings.enabled) return { deny: OFF_START }
  if (!now.started) return null
  if (await hasBoard(now)) return { project: now, created: false }

  // A project with records of its own but no board is missing one of them: the agent writes it, a start does not
  // invent it. That is also what a start that failed midway leaves behind.
  return { project: now, noBoard: true }
}

// Start Shift in a project that has none, on the owner's word: the settings a start writes, kept out of the project's
// git, an empty board and the default language decision shared by both roles. `created`: this call wrote the
// board; false when a board was already there; `noBoard`: a project that runs without a board, which a start does not
// invent one for. Every step decides on a project read afresh: what the owner or another chat did in between decides,
// and the state it ended in is the answer.
export async function startProject(
  project: Project,
  language: keyof typeof FIRST_DECISION = 'ru',
  sources: unknown = ['docs'],
): Promise<{ deny: string } | { project: Project; created: boolean } | { project: Project; noBoard: true }> {
  // The disk store: a project passed in may hold a view of records that are gone by now.
  const store = project.working?.disk ?? project.store
  const { root, actor } = project
  const board = `${root}/${BOARD}`
  const initial = await loadProject(store, root, actor)
  const decided = await plan(initial)
  if (decided !== null) return decided
  if (!Array.isArray(sources)) return { deny: 'Expected sources to be a list of project-relative folders or documents.' }
  const paths = new Set<string>()
  for (const source of sources) {
    const path = typeof source === 'string' && isInside(source) && normalize(source)
    if (
      !path ||
      !path.trim() ||
      /[\\:"`\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(path) ||
      path.split('/').some(part => /^\.(git|shift)$/i.test(part))
    )
      return { deny: 'Use project-relative folders or files outside .git and .shift in sources.' }
    paths.add(path)
  }
  const current = await loadProject(store, root, actor, actor, 'init')
  const again = await plan(current)
  if (again !== null) return again
  const owner = `${root}/${OWNER}`
  const ownerExists = await store.exists(owner, 'checked')
  if (ownerExists && !(await readable(store, owner))) return { deny: `Could not create ${OWNER}. Check the path and retry.` }

  // Publish the final selection once. A failed settings write must never leave a board with different roots.
  const original = current.settingsText
  const document = settingsDocument(original ?? '', true, [...paths])
  if (typeof document === 'string') return { deny: document }
  const free = store.nativeRecords
    ? await archiveCall<boolean>(current, { action: 'glossary-free' }).catch(() => false)
    : !(await store.exists(`${root}/${NAMES.glossary}`, 'checked'))
  const next = free ? projectGlossarySettings(document.next) : document.next
  const parsed = parseSettings(next)
  if (typeof parsed === 'string') return { deny: parsed }
  const kept = await keepRecordsOut(current)
  if ('deny' in kept) return kept
  const path = `${root}/${SETTINGS}`
  const latest = await loadProject(store, root, actor)
  const changed = await plan(latest)
  if (changed !== null) return changed
  if (latest.settingsText !== original) return { deny: 'Settings changed during initialization. Retry the start.' }
  const abort = async (deny: string) => {
    // Restore only our own settings and only while no records have appeared.
    if (
      next !== original &&
      (await store.read(path)) === next &&
      !(await hasRecords(store, root, await store.stamps(`${root}/${DIR}`).catch(() => null)))
    ) {
      try {
        await store.write(path, original ?? '', next)
      } catch (error) {
        return { deny: `Could not restore ${SETTINGS} after a failed start: ${String(error)}` }
      }
    }
    return { deny }
  }
  try {
    if (next !== original) await store.write(path, next, original)
    if ((await store.read(path)) !== next) return abort('Settings changed during initialization. Retry the start.')
  } catch (error) {
    // A writer can fail while removing the temporary name after publication.
    const deny = `Could not initialize ${SETTINGS}: ${String(error)}`
    if ((error as { code?: string })?.code === 'EEXIST') return { deny }
    return abort(deny)
  }
  let failure: string | null = null
  try {
    // Initialize both records in one archive transaction. Never restore a revoked decision.
    if (current.working && !ownerExists && !(await store.exists(board))) {
      await current.working.put({
        [NAMES.board]: { text: EMPTY_BOARD, revision: '' },
        [NAMES.owner]: { text: FIRST_DECISION[language], revision: '' },
      })
    } else {
      await current.store.write(board, EMPTY_BOARD, null)
      try {
        await current.store.write(owner, FIRST_DECISION[language], null)
      } catch (error) {
        if (!(await readable(current.store, owner))) return { deny: `Created ${BOARD} but could not create ${OWNER}: ${String(error)}` }
      }
    }
  } catch (error) {
    failure = `Could not create ${BOARD}: ${String(error)}`
  }
  const ended = await plan(await loadProject(store, root, actor))
  if (ended !== null && 'deny' in ended) return ended
  // A board that is there now is this call's or another starter's. A project that lost it again, or that is somebody
  // else's without one, is not a start.
  if (ended === null || 'noBoard' in ended) return abort(failure ?? `The board did not survive the start. Create ${BOARD} and call again.`)
  return { project: ended.project, created: failure === null }
}
