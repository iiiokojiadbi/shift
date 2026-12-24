import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { annotation, localAdvice, shadowKey } from './annotations.mjs'
import { absentAddress, checkSettings, contents, fileSignature } from './document-files.mjs'
import { contentID } from './records.mjs'

// Resolve Git once, outside the archive writer. Recheck the worktree's own
// HEAD under the lock. Detached, sparse and transitioning checkouts cannot
// prove that a missing file belongs to the branch which saved its hints.
export function checkoutGuard(history, missing) {
  const root = realpathSync(dirname(dirname(history)))
  const unknown = () => null
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_INDEX_FILE) return unknown
  const run = (...args) =>
    spawnSync('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      timeout: 2000,
      windowsHide: true,
    })
  const git = run('rev-parse', '--absolute-git-dir')
  if (git.status !== 0) {
    if (git.status !== 128 || !git.stderr?.startsWith('fatal: not a git repository (or any ')) return unknown
    return () => {
      try {
        for (let dir = root; ; dir = dirname(dir)) {
          if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) return null
          if (dir === dirname(dir)) return 'no-git'
        }
      } catch {
        return null
      }
    }
  }
  const dir = git.stdout.trimEnd()
  const ref = run('symbolic-ref', '-q', 'HEAD')
  if (ref.status !== 0 || !ref.stdout.startsWith('refs/heads/')) return unknown
  // An indirect ref backend may leave a constant placeholder in HEAD.
  const expected = 'ref: ' + ref.stdout.trimEnd()
  const key = contentID(dir + '\0' + expected)
  function current() {
    try {
      if (
        ['index.lock', 'HEAD.lock', 'rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD'].some(name =>
          lstatSync(join(dir, name), { throwIfNoEntry: false }),
        )
      )
        return null
      return contents(join(dir, 'HEAD'))?.trimEnd() === expected ? key : null
    } catch {
      return null
    }
  }
  const initial = current()
  if (!initial) return unknown
  if (!missing) return current
  // Checkout can publish the new index and release index.lock before
  // changing HEAD. Never treat a staged deletion as final in that window.
  function indexStamp() {
    try {
      const info = lstatSync(join(dir, 'index'), { bigint: true, throwIfNoEntry: false })
      return info ? fileSignature(info) : ''
    } catch {
      return null
    }
  }
  const index = indexStamp()
  if (index === null) return unknown
  const paths = missing.map(([path]) => path)
  const staged = run(
    'diff',
    '--cached',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--relative',
    '--name-only',
    '-z',
    '--',
    ...paths,
  )
  if (staged.status !== 0) return unknown
  const tracked = run('ls-files', '-v', '-z', '--', ...paths)
  if (tracked.status !== 0) return unknown
  const changed = new Set(staged.stdout.split('\0'))
  for (const row of tracked.stdout.split('\0')) if (row && !row.startsWith('H ')) changed.add(row.slice(2))
  return path => (!changed.has(path) && current() === initial && indexStamp() === index ? initial : null)
}

// Do not attribute a nested repository's files to the outer checkout.
// Advice kept when editing a sibling may belong to another branch.
export function documentCheckout(root, path, guard, previous) {
  const checkout = guard?.(path)
  if (!checkout || (previous && previous.checkout !== checkout)) return null
  let current = root
  try {
    for (const part of path.split('/').slice(0, -1)) {
      current = join(current, part)
      const info = lstatSync(current, { throwIfNoEntry: false })
      if (!info) break
      if (!info.isDirectory() || lstatSync(join(current, '.git'), { throwIfNoEntry: false })) return null
    }
  } catch {
    return null
  }
  return checkout
}

// Reconcile only an exact snapshot of the current tree. Keep retired
// versions in private history, never in the exact-match or anchor search.
export function retireMissing(history, root, store, request) {
  const checkout = request.checkout()
  if (!checkout) return 0
  const tree = contentID(root)
  checkSettings(root, request.expected?.settings ?? null)
  let retired = 0
  for (const [path, revision] of request.missing) {
    const record = annotation(store, path)
    if (!revision || record.revision !== revision || !localAdvice(record, tree)) continue
    const versions = record.versions.filter(row => row.tree === tree)
    const selection = record.selection?.tree === tree ? record.selection : undefined
    if (versions.some(row => row.checkout !== checkout) || (selection && selection.checkout !== checkout)) continue
    if (!versions.length && !selection) continue
    if (path.split('/').some(part => /^\.shift$/i.test(part)) || !absentAddress(history, store, path)) continue
    const updated = { ...record, revision: randomUUID(), versions: record.versions.filter(row => row.tree !== tree) }
    if (selection) delete updated.selection
    if (record.managed) updated.managed = record.managed.filter(key => key !== tree)
    if (record.markers) delete updated.markers[tree]
    updated.retired = [...(record.retired ?? []), { versions, selection }]
    if (documentCheckout(root, path, request.checkout) !== checkout || !absentAddress(history, store, path)) continue
    store.setProof(shadowKey(path), updated)
    retired++
  }
  return retired
}
