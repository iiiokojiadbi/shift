import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, rmSync } from 'node:fs'
import { join } from 'node:path'

// Build trees from an explicit set of blobs. No checkout, user index, hooks or attributes from the code repository.
export function repository(base, directory = join(base, 'memory.git')) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  for (const k of Object.keys(env)) if (k.startsWith('GIT_') && k !== 'GIT_TERMINAL_PROMPT') delete env[k]
  const git = (args, input, index) =>
    execFileSync(
      'git',
      [
        `--git-dir=${directory}`,
        '-c',
        `core.hooksPath=${join(base, 'no-hooks')}`,
        '-c',
        'commit.gpgSign=false',
        '-c',
        'user.name=Shift',
        '-c',
        'user.email=shift@localhost',
        ...args,
      ],
      {
        cwd: base,
        env: index ? { ...env, GIT_INDEX_FILE: index } : env,
        input,
        stdio: ['pipe', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 64 * 1024 * 1024,
      },
    )
  const head = () => git(['rev-parse', '--verify', 'HEAD']).trim()
  const tree = rev =>
    Object.fromEntries(
      git(['ls-tree', '-rz', rev])
        .split('\0')
        .filter(Boolean)
        .map(row => {
          const [mode, path] = row.split('\t')
          if (!/^100644 blob [0-9a-f]+$/.test(mode) || !path) throw Error('Invalid backup tree')
          return [path, mode.slice(12)]
        }),
    )
  const content = (rev, path) => git(['show', `${rev}:${path}`])
  function commit(patch, subject, id, full = false) {
    const parent = git(['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}']).trim()
    if (id && git(['log', '-1', '--format=%H', '--fixed-strings', `--grep=Transaction: ${id}`]).trim()) {
      if (!full) return parent
      // The gap was committed before interruption. Files outside the queues may have changed since.
      id = undefined
    }
    const index = join(base, `index-${randomUUID()}`)
    try {
      if (full) {
        const prior = tree(parent)
        const changed = {}
        for (const path of new Set([...Object.keys(prior), ...Object.keys(patch)])) {
          const value = patch[path]
          if (value === undefined) changed[path] = null
          else if (
            !prior[path] ||
            createHash(parent.length === 40 ? 'sha1' : 'sha256')
              .update(`blob ${Buffer.byteLength(value)}\0`)
              .update(value)
              .digest('hex') !== prior[path]
          )
            changed[path] = value
        }
        patch = changed
        if (!id && !Object.keys(patch).length) return parent
      }
      git(['read-tree', parent], undefined, index)
      const lines = []
      for (const [path, body] of Object.entries(patch)) {
        if (!path || path.includes('\0') || path.includes('\t') || path.includes('\n')) throw Error('Invalid backup name')
        const row = body === null ? `0 ${'0'.repeat(parent.length)}` : `100644 ${git(['hash-object', '-w', '--stdin'], body).trim()}`
        lines.push(`${row}\t${path}\0`)
      }
      git(['update-index', '-z', '--index-info'], lines.join(''), index)
      const next = git(['write-tree'], undefined, index).trim()
      if (next === git(['rev-parse', `${parent}^{tree}`]).trim() && !id) return parent
      const sha = git(['commit-tree', next, '-p', parent], `${subject + (id ? `\n\nTransaction: ${id}` : '')}\n`).trim()
      git(['update-ref', 'refs/heads/main', sha, parent])
      return sha
    } finally {
      rmSync(index, { force: true })
      rmSync(`${index}.lock`, { force: true })
    }
  }
  function init(id = randomUUID()) {
    if (lstatSync(directory, { throwIfNoEntry: false })) throw Error('Existing memory repository')
    git(['init', '--bare', '--initial-branch=main', directory])
    const empty = git(['mktree'], '').trim()
    const first = git(['commit-tree', empty], `Initialize private Shift memory\n\nProject: ${id}\n`).trim()
    git(['update-ref', 'refs/heads/main', first])
  }
  function resolveCommit(id) {
    if (!/^[0-9a-f]{7,64}$/.test(id)) throw Error('Expected a commit ID from backup log')
    return git(['rev-parse', '--verify', `${id}^{commit}`]).trim()
  }
  function history() {
    return git(['log', '-40', '--format=%H%x09%aI%x09%s'])
      .trim()
      .split('\n')
      .map(row => {
        const [id, at, title] = row.split('\t')
        return { id, at, title }
      })
      .filter(row => row.title !== 'Initialize private Shift memory')
  }
  function diff(id) {
    return git(['show', '--format=', '--no-ext-diff', '--no-textconv', resolveCommit(id), '--'])
  }
  return { git, init, head, tree, content, commit, directory, resolveCommit, history, diff }
}
