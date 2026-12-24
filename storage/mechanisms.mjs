// Checking a mechanism never refreshes its baseline. Only a matching, explicit
// confirmation publishes the bytes the agent inspected, independent of Git.
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { contentID } from './records.mjs'

function digest(root, path) {
  let file = root
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..' || /[\\:\p{Cc}]/u.test(part) || /^\.git$/i.test(part)) throw Error('Invalid path')
    file = join(file, part)
    const info = lstatSync(file)
    if (!info.isDirectory() && !info.isFile()) throw Error('Invalid source')
  }
  const info = lstatSync(file)
  if (!info.isFile() || info.nlink !== 1 || realpathSync(file) !== file) throw Error('Invalid source')
  return contentID(readFileSync(file))
}

function fingerprint(root, path) {
  try {
    if (path.split('/').some(part => /^\.shift$/i.test(part))) return null
    return digest(root, path)
  } catch {
    return null
  }
}

// Optional provenance is collected only on confirmation. Do not refresh the
// index, expand pathspecs or invoke a repository's file system monitor.
function provenance(root, paths) {
  function git(...args) {
    try {
      return execFileSync('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 2000,
      }).trim()
    } catch {
      return null
    }
  }
  const branch = git('symbolic-ref', '--short', 'HEAD')
  const commit = git('rev-parse', '--verify', 'HEAD')
  if (!branch && !commit) return {}
  const status = git('status', '--porcelain', '--ignored', '--untracked-files=all', '--', ...paths)
  return { branch, commit, dirty: status === null ? null : !!status }
}

export function prepareMechanism(db, r, paths) {
  if (
    !/^knowledge\/mechanism(?:-[^/\\:`\p{Cc}]+)?\.md$/u.test(r.file) ||
    !Array.isArray(paths) ||
    !paths.length ||
    paths.some(p => typeof p !== 'string')
  )
    throw Error('Expected a mechanism and its entry points')
  const root = realpathSync(dirname(dirname(db)))
  const record = contentID(r.text)
  if (r.action === 'mechanism-status') {
    r.compareProof = saved => {
      if (!saved || saved.record !== record || saved.revision !== r.revision) return { state: 'unverified' }
      const previous = new Map(saved.files)
      const changed = []
      const unavailable = []
      for (const path of paths) {
        const hash = fingerprint(root, path)
        if (!hash) unavailable.push(path)
        else if (previous.get(path) !== hash) changed.push(path)
      }
      const { at, branch, commit, dirty } = saved
      return { state: unavailable.length || changed.length ? 'check' : 'match', changed, unavailable, at, branch, commit, dirty }
    }
    return
  }
  const files = paths.map(path => [path, fingerprint(root, path)])
  const unavailable = files.filter(([, hash]) => !hash).map(([path]) => path)
  const token = `m-${contentID(JSON.stringify([root, r.file, r.revision, record, files]))}`
  if (unavailable.length) throw Error(`Missing, linked or unreadable entry points: ${unavailable.join(', ')}`)
  if (r.action === 'mechanism-inspect') return { token }
  if (token !== r.key) throw Error('Mechanism or sources changed. Reread the mechanism, inspect again and repeat the check.')
  const git = provenance(root, paths)
  // Git can take time. Do the last comparison after that lookup, before
  // opening the archive writer, and retain only the original fingerprints.
  if (files.some(([path, hash]) => fingerprint(root, path) !== hash)) throw Error('Sources changed. Inspect again and repeat the check.')
  r.proof = { record, revision: r.revision, files, at: new Date().toISOString(), ...git }
  if (!r.revision) r.checkDisk = () => digest(root, `.shift/${r.file}`) === record
}

export function mechanismOperation(store, r) {
  const key = `meta:mechanism:${contentID(r.file)}`
  if (r.action === 'mechanism-status') return r.compareProof(store.proof?.(key))
  const current = r.revision ? store.working.get(r.file) : null
  if (r.revision ? current?.revision !== r.revision || current.text !== r.text : !r.checkDisk())
    throw Error('Mechanism changed. Reread the mechanism, inspect again and repeat the check.')
  store.setProof(key, r.proof)
  return { at: r.proof.at }
}
