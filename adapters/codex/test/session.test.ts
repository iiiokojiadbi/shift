import { afterAll, expect, test } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { nodeStore } from '../../npm/store'
import { cleanup, scratch } from '../../npm/test/scratch'
import { type Fields, fields } from '../protocol'
import { Session } from '../session'

afterAll(cleanup)

test('a scripted edit refreshes pins in the map and names only the affected sections in the notice', async () => {
  const root = await scratch('codex-map')
  const docs = join(root, 'docs')
  const records = join(root, '.shift')
  await Promise.all([mkdir(docs), mkdir(records)])
  await writeFile(join(records, 'settings.toml'), 'commit = true\n[files]\nshift = "MAP.md"\n[docs]\ndirs = ["docs"]\ntoc = true\n')
  await writeFile(join(root, 'MAP.md'), '# Rules\nKeep knowledge in project docs.\n')
  const file = join(docs, 'build.md')
  await writeFile(file, '---\ndescription: Build procedure\n---\n# Build\n\n## Start\n')
  const calls: Fields[] = []
  const session = new Session(
    'thread',
    root,
    undefined,
    async (_method, params) => {
      calls.push(params)
      return {}
    },
    () => {},
  )
  await session.ownerRequest('turn/start', { input: [] })
  await writeFile(file, '---\ndescription: Build procedure\n---\n# Build\n\n## Verify\n\n> [!IMPORTANT]\n> Inspect the produced binary.\n')
  await session.ownerRequest('turn/start', { input: [] })
  const context = fields(fields(calls[1]?.additionalContext).shift).value
  expect(context).not.toContain('Keep knowledge in project docs.')
  expect(context).not.toContain('Inspect the produced binary.')
  expect(context).toContain('docs/build.md')
  expect(context).toContain('Verify (new)')
  expect(context).toContain('Start (deleted)')
  expect(await readFile(join(root, 'MAP.md'), 'utf8')).toBe('# Rules\nKeep knowledge in project docs.\n')
  const local = await readFile(join(records, 'SHIFT.md'), 'utf8')
  expect(local).toContain('Inspect the produced binary.')
  expect(local).toContain('Keep knowledge in project docs.')
  expect(await session.tool('doc_outline', { path: 'docs/build.md' }, 'turn')).toContain('Verify')
  await writeFile(join(records, 'workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  const reply = await session.tool('shift_read', { path: 'docs/build.md', section: 'Verify' }, 'turn')
  expect(reply).toBe('## Verify\n\n> [!IMPORTANT]\n> Inspect the produced binary.')
  const query = async (request: object) => JSON.parse((await nodeStore.archive?.(root, JSON.stringify(request))) ?? 'null')
  const reads = await query({ action: 'context-list', kind: 'read' })
  expect(reads).toMatchObject([{ kind: 'read', host: 'codex', role: 'main', session: 'thread', path: 'docs/build.md', heading: 'Verify' }])
  expect(await query({ action: 'context-read', id: reads[0].id })).toEqual({ ...reads[0], glossaryPath: '.shift/GLOSSARY.md', text: reply })
  await expect(session.tool('shift', { letter: '../outside', review: 'no_changes_needed' }, 'turn')).rejects.toThrow('inside this project')
  await expect(session.tool('shift', { letter: '.shift/letter.md', after: 'wait' }, 'turn')).rejects.toThrow('Pass review')
  await writeFile(join(records, 'settings.toml'), 'enabled = false')
  await session.ownerRequest('turn/start', { input: [] })
  expect(calls[2]?.additionalContext).toBeUndefined()
  await expect(session.tool('shift_guide', {}, 'turn')).rejects.toThrow('disabled')
})
