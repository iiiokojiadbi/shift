import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sectionRange } from '../core/src/markdown'

const root = resolve(import.meta.dirname, '..')
const records = readFileSync(resolve(root, 'docs/records.md'), 'utf8').replaceAll('\r\n', '\n')
const { first, after } = sectionRange(records, 'Upgrading an existing project')
const chapter = records.split('\n').slice(first, after).join('\n').trimEnd()
if (!chapter.includes('\n')) throw new Error('Missing upgrade instructions in docs/records.md')
const path = resolve(root, 'core/src/texts/upgrade-guide.ts')
const text = `export const UPGRADE_GUIDE = ${JSON.stringify(chapter)}\n`
if (!existsSync(path) || readFileSync(path, 'utf8') !== text) writeFileSync(path, text)
