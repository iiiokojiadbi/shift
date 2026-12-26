import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sectionRange } from '../core/src/markdown'

const root = resolve(import.meta.dirname, '..')
const guide = readFileSync(resolve(root, 'docs/upgrade.md'), 'utf8').replaceAll('\r\n', '\n')
const { first, after } = sectionRange(guide, 'Upgrading an existing project')
const chapter = guide.split('\n').slice(first, after).join('\n').trimEnd()
if (!chapter.includes('\n')) throw new Error('Missing upgrade instructions in docs/upgrade.md')
const path = resolve(root, 'core/src/texts/upgrade-guide.ts')
const text = `export const UPGRADE_GUIDE = ${JSON.stringify(chapter)}\n`
if (!existsSync(path) || readFileSync(path, 'utf8') !== text) writeFileSync(path, text)
