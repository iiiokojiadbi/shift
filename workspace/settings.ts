import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { z } from 'zod'
import { defaults, languages } from './options'

const ids = defaults.board.statuses
const status = z.enum(ids)
const language = z.enum(languages)
const schema = z.strictObject({
  schema_version: z.literal(1),
  ui: z
    .strictObject({ language, theme: z.enum(['light', 'dark']) })
    .partial()
    .optional(),
  cases: z
    .strictObject({ language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/), default_status: status })
    .partial()
    .optional(),
  board: z
    .strictObject({
      statuses: z
        .array(status)
        .length(ids.length)
        .refine(list => new Set(list).size === ids.length, 'Include each status exactly once'),
    })
    .partial()
    .optional(),
})

function layer(path: string): z.infer<typeof schema> | undefined {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return
  if (!info.isFile() || info.size > 65536) throw Error(`${path}: expected a regular file up to 64 KiB`)
  try {
    const raw = parse(readFileSync(path, 'utf8'))
    if (raw.schema_version !== 1) throw Error('Expected schema_version = 1')
    // A TOML date is an object with no enumerable keys, just like an empty table to Zod.
    for (const [name, value] of Object.entries(raw)) {
      if (value instanceof Date) throw Error(`Expected a table for ${name}`)
    }
    const result = schema.safeParse(raw)
    if (!result.success) throw Error(z.prettifyError(result.error))
    return result.data
  } catch (error) {
    throw Error(`${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function workspaceSettings(root?: string) {
  const file = (dir: string) => join(dir, '.shift', 'workspace.toml')
  const global = layer(file(homedir()))
  const project = root && file(root) !== file(homedir()) ? layer(file(root)) : undefined
  return {
    schema_version: defaults.schema_version,
    ui: { ...defaults.ui, ...global?.ui, ...project?.ui },
    cases: { ...defaults.cases, ...global?.cases, ...project?.cases },
    board: { ...defaults.board, ...global?.board, ...project?.board },
  }
}
export type Settings = ReturnType<typeof workspaceSettings>
