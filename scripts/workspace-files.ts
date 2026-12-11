// Explicit inventory: development databases, test fixtures and dependency caches must never enter a release.
export const archiveFiles = [
  'archive.mjs',
  'bbolt.mjs',
  'context.mjs',
  'store.mjs',
  'migration.mjs',
  'cli.mjs',
  'dependencies.cjs',
  'operations.mjs',
  'records.mjs',
  'package.json',
  'package-lock.json',
]
export const workspaceFiles = [
  'cli.mjs',
  'cli/commands.mjs',
  'cli/output.mjs',
  'criteria.mjs',
  'storage/cases.mjs',
  'storage/catalog.mjs',
  'storage/transactions.mjs',
  'server/lifecycle.mjs',
  'server/routes.mjs',
  'index.html',
  'app.js',
  'style.css',
  'project.mjs',
]
