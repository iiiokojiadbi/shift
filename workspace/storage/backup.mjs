import { existsSync } from 'node:fs'

const base = new URL('../../archive/', import.meta.url)
export const runtime = existsSync(new URL('backup.mjs', base)) ? base : new URL('../../runtime/archive/', import.meta.url)
export const backup = await import(new URL('backup.mjs', runtime))
