import { DECISIONS, DIR, GLOSSARY, KNOWLEDGE, MAP, NAMES } from '../layout'
import type { KnowledgeFile, Recent, Work } from '../types'
import { savedBefore } from './archive'
import type { Project } from './load'
import { historyWindow } from './settings'

// The files the mod works on, as a harness gives them; paths are absolute.
export type Store = {
  nativeRecords?: boolean
  // The host chooses the owner's shared chat independently of the session's working directory.
  globalChat?: () => Promise<string | undefined>
  // The installed adapter owns the executable and the child process environment.
  openWorkspace?: (root: string) => Promise<void>
  archive?: (root: string, request: string) => Promise<string>
  // The file's text; null when it is missing or unreadable.
  read: (path: string) => Promise<string | null>
  // Stores that follow directory links supply their physical identity for recursive walks.
  realPath?: (path: string) => Promise<string | null>
  directoryIdentity?: (path: string) => Promise<string | null>
  // Names of the folders or files right under `path`, sorted; none when it is missing.
  list: (path: string, kind: 'dir' | 'file') => Promise<string[]>
  // The files right under `path`, each with a stamp that changes when the file does (its time and size), from one
  // listing and no reads: what the records' look after every tool can afford. A folder that cannot be listed answers
  // as an empty one, as it always has; `listing` tells that case from a folder that is empty or missing.
  stamps: (path: string) => Promise<Record<string, string>>
  // Whether `path` can be listed: `denied` when it is there and the process may not read it.
  listing?: (path: string) => Promise<'ok' | 'missing' | 'denied'>
  // Writes the file whole, making its folders.
  // Settings initialization supplies the text it read, or null to create a missing file.
  // Report a failed comparison as EEXIST so the caller never rolls back a competing writer.
  write: (path: string, text: string, expected?: string | null) => Promise<void>
  // During migration, distinguish a missing path from a failed filesystem lookup.
  exists: (path: string, mode?: 'checked') => Promise<boolean>
  // Runs git with `args` in `root`: its exit code and what it printed; null when there is no git to run.
  git: (root: string, args: readonly string[]) => Promise<{ code: number; stdout: string; stderr?: string } | null>
}

export async function readKnowledge({ store, root, working }: Project): Promise<KnowledgeFile[]> {
  if (working) await working.all()
  return Promise.all(
    (await store.list(`${root}/${KNOWLEDGE}`, 'file'))
      .filter(name => name.endsWith('.md'))
      .map(async name => ({ name, text: (await store.read(`${root}/${KNOWLEDGE}/${name}`)) ?? '' })),
  )
}

// Read current records from one consistent view.
export async function readRecords(project: Project): Promise<Work | null> {
  const fixed = await fixedRecords(project)
  return fixed && { ...fixed, knowledge: await readKnowledge(project) }
}

export async function fixedRecords(project: Project) {
  const { root, store } = project
  const base = `${root}/${DIR}`
  const board = await store.read(`${base}/${NAMES.board}`)
  if (board === null) return null
  return {
    board,
    decisions: await store.read(`${root}/${DECISIONS}`),
    glossary: await store.read(`${root}/${GLOSSARY}`),
    map: await store.read(`${root}/${MAP}`),
  }
}

// The last `count` shifts' about, oldest first, and how many shifts the project has in all.
async function lastShifts(
  project: Project,
  count: number,
  current?: string,
  session?: string,
  preview = true,
  letters = 0,
): Promise<Recent> {
  const { entries: saved, letterChanged } = await savedBefore(project, current, session, preview, letters)
  return {
    ...(letterChanged && { letterChanged }),
    total: saved.length,
    entries: saved.slice(Math.max(0, saved.length - count)).map(e => ({
      name: e.id,
      about: e.about,
      ...(e.files?.[NAMES.letter] === undefined ? {} : { letter: e.files[NAMES.letter] }),
    })),
  }
}

// The current letter occupies the last full slot and is delivered separately.
export function recentShifts(project: Project, current?: string, session?: string, preview = true): Promise<Recent> {
  return lastShifts(project, historyWindow(project.settings) - 1, current, session, preview, project.settings.history.full - 1)
}
