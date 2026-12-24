import { sessionDoctrine } from '../context/instructions'
import { sessionSnapshot } from '../context/session'
import { docsReport } from '../documents/upkeep'
import { MOD, SETTINGS } from '../layout'
import { formatK } from '../markdown'
import type { Project } from '../project/load'
import { migrationChecks, migrationInventory } from '../project/migration'
import { staleLayout } from '../project/privacy'
import { DEFAULT_SETTINGS, SETTING_KEYS, settingValue } from '../project/settings'
import { readRecords } from '../project/store'
import { OWNER_HIGH, OWNER_REVIEW, ownerBudget } from '../records/owner-budget'
import { currentWorkProblem } from '../shift/flows'
import { GRAPH_LAYOUT } from '../texts/doctrine'
import { fileBlock } from '../texts/prompts'
import { BOARD_FORMAT } from '../texts/terms'
import type { SupportLevel } from '../types'

// How the mod is set up in this project: every setting with its value here and the version it came in, the files of
// the session's block and whether the block the session holds is older than them, the record layout.
// `loaded` is the block as this session read it; null when the harness does not keep one.
export async function setupReport(project: Project, loaded: string | null, level?: SupportLevel): Promise<string> {
  const { settings } = project
  const state =
    project.problem !== null
      ? `${project.problem} A shift is refused until this is fixed.`
      : project.settingsText === null
        ? 'No settings file: every key is at its default.'
        : 'It parses.'
  const keys = SETTING_KEYS.map(({ key, since, about }) => {
    const value = settingValue(settings, key)
    const where = project.set.has(key) ? `set here, default ${settingValue(DEFAULT_SETTINGS, key) ?? 'unset'}` : 'default'

    return `- \`${tomlKey(key)}\` = ${value ?? 'unset'} — ${where}, since ${since}: ${about}`
  })

  // Read as they are: a report writes nothing, not even the docs' tocs and map.
  const { files, shadow } = await sessionSnapshot(project, { refresh: false })
  const doctrineChars = sessionDoctrine(settings, level).doctrine.length
  // The files the block held, each tag where a block starts — after the block's opening or a file's end — so a
  // record's own example of a tag is no file.
  const held = [...(loaded ?? '').matchAll(/(?:^<[^\n]*>|<\/(?:file|shift-record)>)\n+<(?:file path|shift-record name)="([^"]+)">\n/g)].map(
    found => found[1] ?? '',
  )
  const gone = held.filter(key => !files.some(file => file.path === key || file.name === key))
  const stale = [
    ...(loaded === null
      ? []
      : files
          .filter(
            file =>
              !loaded.includes(fileBlock(file.path, file.text, file.name)) &&
              !(file.name && loaded.includes(fileBlock(file.path, file.text))),
          )
          .map(file => file.name ?? file.path)),
    ...gone,
  ]
  const none = !settings.enabled
    ? 'None: the mod is off here, `enabled = false`.'
    : (await staleLayout(project)) !== null
      ? 'None: the records are in an older layout; see the Records section.'
      : 'No map, decisions or glossary yet.'
  const shown = settings.enabled ? doctrineChars : 0
  const owner = files.some(f => f.path === settings.files.owner)
    ? await project.store.read(`${project.root}/${settings.files.owner}`)
    : null
  const budget = owner ? await ownerBudget(project, owner) : null
  const block = [
    ...(files.length === 0
      ? [none]
      : files.map(file => `- \`${file.name ?? file.path}\` — ${weight(fileBlock(file.path, file.text, file.name).length)}`)),
    ...(settings.enabled ? [`- the doctrine, the system prompt's "Shift" section — ${weight(doctrineChars)}`] : []),
    `- in all — ${weight(shown + files.reduce((sum, file) => sum + fileBlock(file.path, file.text, file.name).length, 0))}; tokens are estimated at ${CHARS_PER_TOKEN} characters each, more for text that is not English`,
    '',
    ...(budget
      ? [
          `Decisions by role (${budget.estimated ? 'estimate' : 'o200k_base'}) — main ${budget.main}, worker ${budget.worker} tokens. Review at ${OWNER_REVIEW} and ${OWNER_HIGH}. Delivery stays complete.`,
          '',
        ]
      : []),
    stale.length === 0
      ? "This session's block matches them."
      : `Changed or removed since this session's block was read: ${stale.map(path => `\`${path}\``).join(', ')}. The block is read at a session's start and after each shift, so the changes reach it after the next shift or in a new session; use shift_read for the latest text.`,
  ].join('\n')
  // The tree shows the records where they are by default; the settings may keep some elsewhere.
  const moved = (['owner', 'glossary', 'shift'] as const)
    .filter(key => settings.files[key] !== DEFAULT_SETTINGS.files[key])
    .map(key => `\`${DEFAULT_SETTINGS.files[key]}\` is at \`${settings.files[key]}\` here`)

  return [
    `# The ${MOD} mod in this project`,
    '',
    `## Settings — \`${SETTINGS}\``,
    '',
    `The user's file: change it only on their word. ${state} A change takes effect for the session's block at the next shift or in a new session, for everything else at once. Every key, its value here, the mod's version it came in, what it does:`,
    '',
    ...keys,
    '',
    '## Records',
    '',
    await recordsState(project),
    '',
    '## Migration',
    '',
    await migrationReport(project, false),
    '',
    '## The session block',
    '',
    'Loaded whole into every session, with what each costs:',
    '',
    block,
    '',
    '## Documents',
    '',
    (await docsReport(project, 'setup', shadow)) ?? 'No remarks.',
    '',
    `## Files`,
    '',
    GRAPH_LAYOUT,
    ...(moved.length === 0 ? [] : ['', `Moved by the settings: ${moved.join('; ')}.`]),
  ].join('\n')
}

// The records as they are, by every check a shift makes but "nothing changed": a rule added in a newer version, or a
// record broken by a hand outside the agent's tools before the mod looked, shows here and not only at the shift.
async function recordsState(project: Project): Promise<string> {
  if (!project.settings.enabled) return 'Off: `enabled = false`, the mod keeps no records here.'
  const stale = await staleLayout(project)
  if (stale !== null) return stale
  const work = await readRecords(project)
  if (work === null) return `No board yet: create the board before the first shift. ${BOARD_FORMAT}`
  const problem = await currentWorkProblem(project, work)
  return problem === null
    ? 'They pass every check a shift makes of the records, but whether anything changed since the last shift; the letter is checked by the shift itself.'
    : `A shift would refuse them now: ${problem}`
}

// What a text costs in the context: its characters and the tokens they come to, roughly.
const CHARS_PER_TOKEN = 4

function weight(chars: number): string {
  return `${formatK(chars)} characters, ~${formatK(Math.round(chars / CHARS_PER_TOKEN))} tokens`
}

function tomlKey(key: string): string {
  const dot = key.indexOf('.')

  return dot === -1 ? key : `[${key.slice(0, dot)}] ${key.slice(dot + 1)}`
}

export async function migrationReport(project: Project, focused = true): Promise<string> {
  if (!project.started || !project.settings.enabled) return 'Shift is not active here.'
  if (project.problem) return 'Resolve the settings error before migration. See shift_setup.'
  const stale = await staleLayout(project)
  if (stale) return stale
  try {
    const rows = await migrationInventory(project)
    if (focused) {
      rows.push(await migrationChecks(project, rows))
      const docs = await docsReport(project, 'migration')
      if (docs) rows.push(docs)
    }
    rows.push('For upgrade steps use shift_guide(section="migration").')
    return rows.join('\n')
  } catch {
    return 'Migration check incomplete. Check archive and file access. Preserve all sources. See shift_guide(section="migration").'
  }
}
