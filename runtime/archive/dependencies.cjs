// Marketplace checkouts may contain only the plugin files. Cache their pinned npm dependencies outside projects.
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { createRequire } = require('node:module')
const os = require('node:os')
const path = require('node:path')
const versions = require('./package.json').dependencies
const wait = new Int32Array(new SharedArrayBuffer(4))

function npmCommand() {
  if (process.platform !== 'win32') return ['npm']
  for (const dir of [path.dirname(process.execPath), ...(process.env.PATH || '').split(path.delimiter)].filter(path.isAbsolute)) {
    const cli = path.join(dir, 'node_modules/npm/bin/npm-cli.js')
    if (fs.existsSync(cli)) return [process.execPath, cli]
    const exe = path.join(dir, 'npm.exe')
    if (fs.existsSync(exe)) return [exe]
  }
  throw new Error('Install Node.js and npm on PATH to load the Shift archive.')
}

function installed(dir, name) {
  const manifest = path.join(dir, 'node_modules', name, 'package.json')
  try {
    if (JSON.parse(fs.readFileSync(manifest, 'utf8')).version !== versions[name]) return undefined
    return createRequire(manifest)(path.dirname(manifest))
  } catch {
    // Missing or incomplete installs may recover through the pinned cache.
    return undefined
  }
}

module.exports = function dependency(name) {
  if (!Object.hasOwn(versions, name)) throw new Error('Unrecognized archive dependency')
  // The editable repo and npm install can provide dependencies themselves. Never resolve against the current project.
  const root = path.dirname(__dirname)
  const localDirs = [root]
  const modules = path.resolve(root, '../..')
  if (path.basename(root) === 'shift' && path.basename(path.dirname(root)) === '@iiiokojiadbi' && path.basename(modules) === 'node_modules')
    localDirs.push(path.dirname(modules))
  const checkoutRoots = { runtime: 1, 'adapters/npm': 2, 'adapters/codex/plugin': 3, 'adapters/claude-code': 2 }
  for (const [suffix, depth] of Object.entries(checkoutRoots)) {
    if (!root.endsWith(path.sep + suffix.split('/').join(path.sep))) continue
    const source = path.resolve(root, ...Array(depth).fill('..'))
    if (fs.existsSync(path.join(source, 'scripts/sync-core.ts'))) localDirs.push(source)
  }
  for (const dir of localDirs) {
    const result = installed(dir, name)
    if (result) return result
  }
  const lock = fs.readFileSync(path.join(__dirname, 'package-lock.json'))
  const digest = createHash('sha256').update(lock).digest('hex')
  const parent =
    process.env.SHIFT_RUNTIME_CACHE || path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'shift', 'archive')
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
  const target = path.join(parent, [digest, process.platform, process.arch, process.versions.modules].join('-'))
  const ready = installed(target, name)
  if (ready) return ready
  const stage = fs.mkdtempSync(path.join(parent, '.install-'))
  const claim = `${target}.lock`
  const owner = path.join(stage, 'owner')
  fs.writeFileSync(owner, String(process.pid), { mode: 0o600 })
  let held = false
  try {
    const deadline = Date.now() + 125000
    while (!held) {
      try {
        fs.linkSync(owner, claim)
        held = true
      } catch (error) {
        if (['ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EPERM'].includes(error.code)) break
        if (error.code !== 'EEXIST') throw error
        let ownerPid
        try {
          ownerPid = Number(fs.readFileSync(claim, 'utf8'))
        } catch (error) {
          if (error.code === 'ENOENT') continue
          throw error
        }
        if (Number.isSafeInteger(ownerPid) && ownerPid > 0) {
          try {
            process.kill(ownerPid, 0)
          } catch (error) {
            if (error.code === 'ESRCH') break
          }
        }
        const available = installed(target, name)
        if (available) return available
        if (Date.now() >= deadline || Date.now() - (fs.statSync(claim, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 125000) break
        Atomics.wait(wait, 0, 0, 100)
      }
    }
    if (!installed(target, name)) {
      fs.copyFileSync(path.join(__dirname, 'package.json'), path.join(stage, 'package.json'))
      fs.writeFileSync(path.join(stage, 'package-lock.json'), lock)
      const [command, ...args] = npmCommand()
      execFileSync(command, [...args, 'ci', '--ignore-scripts', '--include=optional', '--no-audit', '--no-fund', '--no-bin-links'], {
        cwd: stage,
        timeout: 120000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      if (!installed(stage, name)) throw new Error('Archive dependency missing after npm install')
      if (held && fs.existsSync(target) && !installed(target, name)) {
        const retired = `${stage}.replaced`
        fs.renameSync(target, retired)
        try {
          fs.renameSync(stage, target)
        } finally {
          fs.rmSync(retired, { recursive: true, force: true })
        }
      } else
        try {
          fs.renameSync(stage, target)
        } catch (error) {
          if (!fs.existsSync(target)) throw error
        }
    }
    const result = installed(target, name)
    if (!result) throw new Error(`Archive dependencies are incomplete: ${target}`)
    return result
  } finally {
    if (held) fs.rmSync(claim, { force: true })
    fs.rmSync(stage, { recursive: true, force: true })
  }
}
