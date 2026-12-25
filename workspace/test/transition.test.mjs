import { expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { convertedSettings, transition } from '../../scripts/transition-settings.ts'
import { workspaceProject } from '../project.ts'

test('only explicit, unambiguous schema 3 selections can cross the settings boundary', () => {
  for (const old of [
    '[docs]\ndirs = ["docs"]',
    '[docs]\ndirs = [".shift/docs"]',
    '[docs]\nshadow = []',
    '[docs]\ndirs = []\nshadow = [".shift/docs"]',
    '[docs]\ndirs = []\nsources = []',
    'retired = true\n[docs]\ndirs = []',
    '[files]\nshift = "public.md"\n[docs]\ndirs = []',
  ])
    expect(() => convertedSettings('schema_version = 3\n' + old)).toThrow()
  const off = convertedSettings('schema_version=3\nenabled=false\n[docs]\ndirs=[]')
  expect(off).toMatchObject({ enabled: false, sources: [] })
  expect(off.next).toContain('sources = []')
})

test('preview, stale apply, rollback and the workspace preserve the original project', async () => {
  const base = join(tmpdir(), 'shift')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'transition-'))
  try {
    const root = join(dir, 'project')
    mkdirSync(join(root, '.shift'), { recursive: true })
    const path = join(root, '.shift/settings.toml')
    const alias = join(dir, 'alias')
    symlinkSync(dir, alias, 'junction')
    const backup = join(alias, 'previous')
    const old = 'schema_version = 3 # local\r\n[docs]\r\ndirs=[] # keep\r\nshadow=["docs","manual.txt"]\r\n'
    writeFileSync(path, old)
    const read = () => readFileSync(path, 'utf8')
    expect(await workspaceProject(root)).toBeNull()
    const { revision } = await transition(['preview', root])
    expect(read()).toBe(old)
    const apply = () => transition(['apply', root, revision, backup])
    const rollback = () => transition(['rollback', root, revision, backup])
    writeFileSync(path, old + '# changed')
    await expect(apply()).rejects.toThrow('changed')
    writeFileSync(path, old)
    chmodSync(path, 0o640)
    await apply()
    if (process.platform !== 'win32') expect(statSync(backup).mode & 0o077).toBe(0)
    expect(read()).toContain('# keep\r\nsources=')
    expect((await workspaceProject(root)).settings.docs.sources).toEqual(['docs', 'manual.txt'])
    const current = read()
    writeFileSync(path, current + '# changed')
    await expect(rollback()).rejects.toThrow('changed')
    writeFileSync(path, current)
    await rollback()
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o640)
    expect(read()).toBe(old)
    await expect(apply()).rejects.toThrow('EEXIST')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
