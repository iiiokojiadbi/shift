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

test('file-only memory moves to readable record keys without adopting future edits to the files', async () => {
  const { transitionKnowledge } = await import('../../scripts/transition-knowledge.mjs')
  const { openStore } = await import('../../storage/store.mjs')
  const base = join(tmpdir(), 'shift')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'file-records-'))
  try {
    const root = join(dir, 'project'),
      home = join(root, '.shift')
    mkdirSync(home, { recursive: true })
    mkdirSync(join(root, 'docs'))
    const settings = join(home, 'settings.toml')
    const original =
      'schema_version=3\ncommit=true\n[files]\nowner="docs/rules.md"\nglossary="terms.md"\n[docs]\ndirs=[]\nshadow=["docs"]\n'
    writeFileSync(settings, original)
    writeFileSync(join(home, 'BOARD.md'), '## Goal\nnone\n## Current focus\nnone')
    const terms = join(root, 'terms.md')
    writeFileSync(terms, '## Queue\nMeans: Ordered tasks.')
    writeFileSync(join(root, 'docs/rules.md'), '- Private\n  Permanent main')
    const output = join(dir, 'candidate')
    const plan = transitionKnowledge(root)
    expect(plan.records).toBe(3)
    expect(plan.imported).toContain('docs/rules.md')
    const { revision } = await transition(['preview', root])
    const backup = join(dir, 'before')
    const apply = () => transition(['apply', root, revision, backup])
    await expect(apply()).rejects.toThrow('Export')
    writeFileSync(terms, '## Queue\nMeans: Different.')
    expect(() => transitionKnowledge(root, {}, output, plan.revision)).toThrow('Preview')
    const reviewed = transitionKnowledge(root)
    transitionKnowledge(root, {}, output, reviewed.revision)
    const path = join(home, 'history.db')
    writeFileSync(path, readFileSync(output))
    const db = openStore(path, true)
    try {
      expect(db.get('record:board').text).toContain('Goal')
      expect(db.get('record:decisions').text).toContain('Permanent main')
      expect(db.get('record:glossary').text).toContain('Different')
    } finally {
      db.close()
    }
    writeFileSync(terms, 'changed')
    await expect(apply()).rejects.toThrow('verified')
    expect(readFileSync(settings, 'utf8')).toBe(original)
    writeFileSync(terms, '## Queue\nMeans: Different.')
    await apply()
    writeFileSync(terms, 'changed')
    const project = await workspaceProject(root)
    expect(project.settings.docs.exclude).toContain('docs/rules.md')
    expect((await project.working.all()).glossary.text).toContain('Different')
    expect(readFileSync(terms, 'utf8')).toBe('changed')
    await transition(['rollback', root, revision, backup])
    expect(readFileSync(settings, 'utf8')).toBe(original)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
