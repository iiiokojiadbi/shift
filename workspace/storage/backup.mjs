import { existsSync } from 'node:fs'

const base = new URL('../../archive/', import.meta.url)
export const runtime = existsSync(new URL('backup/operations.mjs', base)) ? base : new URL('../../storage/', import.meta.url)
export const backup = await import(new URL('backup/operations.mjs', runtime))
