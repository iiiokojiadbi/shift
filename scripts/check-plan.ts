import { parse } from '@babel/parser'

export const manifests = [
  'adapters/npm/package.json',
  'adapters/claude-code/.claude-plugin/plugin.json',
  'adapters/codex/plugin/.codex-plugin/plugin.json',
]

export const suites = [
  'test:links',
  'suite:codex',
  'suite:workspace',
  'suite:core',
  'test:archive',
  'suite:claude-code',
  'suite:npm',
] as const
export const full = ['check', 'typecheck', ...suites, 'validate:plugin'] as const
const focused = {
  wording: ['core/test/tools.test.ts'],
  decisions: ['workspace/test/browser/decisions.test.mjs'],
}
export type Job = (typeof full)[number] | keyof typeof focused
type Change = { path: string; removed?: boolean; before?: string; after?: string }

function manual(path: string) {
  return path.startsWith('docs/') && path.endsWith('.md') && path !== 'docs/upgrade.md'
}

// Only the contents of standalone tests and ordinary manuals have a single
// consumer. Helpers, packaged tests and executable examples remain shared.
export function inputGroup(path: string): Job | undefined {
  if (manual(path)) return 'test:links'
  if (/^core\/test\/[^/]+\.test\.ts$/.test(path)) return 'suite:core'
  if (/^adapters\/npm\/test\/[^/]+\.test\.ts$/.test(path)) return 'suite:npm'
  if (/^adapters\/codex\/test\/[^/]+\.test\.ts$/.test(path)) return 'suite:codex'
  if (/^storage\/test\/[^/]+\.test\.mjs$/.test(path)) return 'test:archive'
  if (/^workspace\/test\/(browser\/)?[^/]+\.test\.mjs$/.test(path) || path === 'workspace/test/web.test.ts') return 'suite:workspace'
}

// Ignore just the synchronized top-level version line. Keep other fields and formatting as inputs.
export function withoutVersion(text: string, version: string) {
  const line = '  "version": "' + version + '",'
  if (!/^\d+\.\d+\.\d+$/.test(version) || text.split(line).length !== 2) return text
  return text.replace('\n' + line + '\n', '\n')
}

// A change to interpolation, role routing, or the order of blocks is not a copy edit.
function wordingShape(text: string) {
  const body = parse(text, { sourceType: 'module', plugins: ['typescript'] }).program.body
  for (const statement of body.reverse()) {
    if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') continue
    for (const { id, init } of statement.declarations.reverse()) {
      if (id.type !== 'Identifier' || !['lookup', 'author', 'report'].includes(id.name)) continue
      if (init?.type !== 'StringLiteral' && !(init?.type === 'TemplateLiteral' && !init.expressions.length)) continue
      text = text.slice(0, id.end!) + " = ''" + text.slice(init.end!)
    }
  }
  return text
}

export function plan(changes: Change[]) {
  const jobs = new Set<Job>()
  function add(...names: Job[]) {
    for (const name of names) jobs.add(name)
  }
  for (const { path, before, after } of changes) {
    if (path === 'CHANGELOG.md' || manifests.includes(path)) {
      add('check', 'validate:plugin')
      if (path === 'CHANGELOG.md') {
        add('test:links')
        continue
      }
      if (!before || !after || withoutVersion(before, JSON.parse(before).version) !== withoutVersion(after, JSON.parse(after).version))
        return { jobs: full, reason: path + ' changed beyond the version' }
    } else if (path === 'AGENTS.md' || manual(path)) {
      add('test:links')
    } else if (
      path === 'core/test/tools.test.ts' ||
      (path === 'core/src/texts/user.ts' && before && after && wordingShape(before) === wordingShape(after))
    ) {
      add('check', 'typecheck', 'wording')
    } else if (path === 'workspace/test/browser/decisions.test.mjs') {
      add('check', 'decisions')
    } else if (path.startsWith('adapters/codex/')) {
      add('check', 'typecheck', 'suite:codex')
    } else if (path.startsWith('adapters/claude-code/')) {
      add('check', 'typecheck', 'suite:claude-code', 'validate:plugin')
    } else if (
      path.startsWith('adapters/npm/') &&
      path !== 'adapters/npm/test/scratch.ts' &&
      path !== 'adapters/npm/test/native-history.ts'
    ) {
      add('check', 'typecheck', 'suite:npm')
    } else if (
      path.startsWith('workspace/web/') ||
      path.startsWith('workspace/server/') ||
      path === 'scripts/build-web.mjs' ||
      path.startsWith('workspace/test/browser/')
    ) {
      add('check', 'typecheck', 'suite:workspace')
    } else {
      return { jobs: full, reason: 'shared or unclassified input ' + path }
    }
  }
  // Moving or deleting a source can break a link even when no manual changed.
  if (changes.some(change => change.removed)) add('test:links')
  if (jobs.has('suite:workspace')) jobs.delete('decisions')
  return { jobs: [...jobs], reason: changes.length ? 'changed paths ' + changes.map(c => c.path).join(', ') : 'no changes' }
}

// Build only for consumers that will actually run. The plugin and web
// builds both prepare the shared readers, and only the web build needs Vite.
export function buildsFor(jobs: ReadonlySet<Job>) {
  const targets = []
  if (jobs.has('suite:npm')) targets.push('build:runtime')
  if (jobs.has('suite:workspace') || jobs.has('decisions')) targets.push('build:web')
  const pluginJobs: Job[] = ['suite:npm', 'suite:codex', 'suite:claude-code', 'validate:plugin']
  if (pluginJobs.some(job => jobs.has(job))) targets.push('build')
  if (!targets.length && [...jobs].some(job => job !== 'check' && job !== 'typecheck')) targets.push('build:guide')
  return targets
}

export function command(job: Job) {
  if (job === 'wording' || job === 'decisions') return ['test', '--isolate', ...focused[job]]
  return ['run', job]
}

export function covers(job: Job, passed: Set<Job>) {
  if (passed.has(job)) return true
  if (job === 'wording') return passed.has('suite:core')
  return job === 'decisions' && passed.has('suite:workspace')
}
