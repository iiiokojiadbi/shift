const { execFile, spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { access, copyFile, link, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } = require('node:fs/promises')
const { homedir, tmpdir } = require('node:os')
const { basename, delimiter, dirname, isAbsolute, join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')

const own = require('./package.json')
const platform = `${process.platform}-${process.arch}`
const version = `${own.version}-${platform}`
const alias = `${own.name}-runtime-${platform}`
const endings = {
  'linux-x64': 'linux_amd64',
  'linux-arm64': 'linux_arm64',
  'darwin-x64': 'darwin_amd64',
  'darwin-arm64': 'darwin_arm64',
  'win32-x64': 'windows_amd64.exe',
}
const executable = endings[platform] && `shift-bd-${endings[platform]}`
const missing = error => error.code === 'ENOENT' || error.code === 'ENOTDIR'
const digest = text => createHash('sha256').update(text).digest('hex')
const installLease = 135_000

async function installedPath() {
  // Bun's module resolver can install missing dependencies. Only inspect aliases already on disk.
  for (let dir = __dirname; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', alias)
    try {
      const installed = JSON.parse(await readFile(join(candidate, 'package.json'), 'utf8'))
      if (installed.name === own.name && installed.version === version) return join(candidate, executable)
    } catch (error) {
      if (!missing(error) && !(error instanceof SyntaxError)) throw error
    }
    if (dir === dirname(dir)) return null
  }
}

function cacheRoot() {
  if (process.env.SHIFT_RUNTIME_CACHE) return resolve(process.env.SHIFT_RUNTIME_CACHE)
  const home = homedir()
  const base =
    process.platform === 'win32'
      ? (process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'))
      : process.platform === 'darwin'
        ? join(home, 'Library', 'Caches')
        : (process.env.XDG_CACHE_HOME ?? join(home, '.cache'))
  return join(base, 'shift', 'runtime')
}

function stamp(stats) {
  return [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeNs, stats.ctimeNs].join(':')
}

async function remember(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(dirname(path), `.receipt-${process.pid}-`))
  try {
    const temp = join(dir, 'stamp')
    await writeFile(temp, value, { mode: 0o600 })
    await rename(temp, path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function validBinary(path, expected, receipt) {
  try {
    const before = await lstat(path, { bigint: true })
    if (!before.isFile() || (process.platform !== 'win32' && !(before.mode & 0o111n))) return false
    const first = stamp(before)
    if ((await readFile(receipt, 'utf8').catch(() => '')) === first) return stamp(await lstat(path, { bigint: true })) === first
    const hash = createHash('sha256')
    const fd = await open(path, 'r')
    try {
      if (stamp(await fd.stat({ bigint: true })) !== first) return false
      for await (const bytes of fd.createReadStream({ autoClose: false })) hash.update(bytes)
      if (hash.digest('hex') !== expected || stamp(await fd.stat({ bigint: true })) !== first) return false
    } finally {
      await fd.close()
    }
    if (stamp(await lstat(path, { bigint: true })) !== first) return false
    // Verification still succeeds when a ready alias is readable and the cache cannot be written.
    await remember(receipt, first).catch(() => {})
    return stamp(await lstat(path, { bigint: true })) === first
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
}

async function npmCommand() {
  if (process.platform !== 'win32') return ['npm']
  // A .cmd needs cmd.exe and reparses arguments. Locate a real executable or run npm's JS CLI directly.
  const configured = process.env.npm_execpath
  if (configured && isAbsolute(configured) && basename(configured).toLowerCase() === 'npm-cli.js') return ['node.exe', configured]
  const paths = [dirname(process.execPath), ...(process.env.PATH ?? '').split(delimiter)].filter(isAbsolute)
  for (const dir of paths) {
    const exe = join(dir, 'npm.exe')
    if (
      await access(exe).then(
        () => true,
        () => false,
      )
    )
      return [exe]
    const cli = join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (
      await access(cli).then(
        () => true,
        () => false,
      )
    )
      return ['node.exe', cli]
  }
  throw new Error('Install Node.js and npm on PATH to download the Shift runtime.')
}

async function installRuntime(neutral, target) {
  const [command, ...prefix] = await npmCommand()
  const reference = `${own.name}@${version}`
  const dependencies = { [own.name]: version }
  await writeFile(join(neutral, 'package.json'), JSON.stringify({ private: true, dependencies }))
  await writeFile(
    join(neutral, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: { '': { dependencies }, [`node_modules/${own.name}`]: { version, integrity: target.integrity } },
    }),
  )
  try {
    // Let npm check the trusted release integrity while extracting. No project npmrc, registry URL or script is supplied.
    await promisify(execFile)(command, [...prefix, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--no-bin-links'], {
      cwd: neutral,
      timeout: 120_000,
      windowsHide: true,
    })
  } catch (error) {
    throw new Error(`Could not obtain the Shift runtime ${reference}: ${error.stderr?.trim() || error.message}`)
  }
  return join(neutral, 'node_modules', own.name, executable)
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

async function cleanStages(parent, prefix) {
  for (const name of await readdir(parent).catch(() => [])) {
    if (!name.startsWith(prefix)) continue
    const pid = Number(name.slice(prefix.length).split('-')[0])
    if (Number.isSafeInteger(pid) && pid > 0 && !alive(pid)) await rm(join(parent, name), { recursive: true, force: true }).catch(() => {})
  }
}

async function publishBinary(path, target, receipt) {
  const parent = dirname(path)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const temp = join(tmpdir(), `shift-pack-${digest(homedir()).slice(0, 16)}-`)
  await cleanStages(tmpdir(), basename(temp))
  await cleanStages(parent, '.download-')
  await cleanStages(parent, '.receipt-')
  const stage = await mkdtemp(join(parent, `.download-${process.pid}-`))
  const lock = join(parent, '.install')
  const owner = join(stage, 'owner')
  const claim = basename(stage)
  let locked = false
  try {
    await writeFile(owner, claim, { mode: 0o600 })
    const deadline = Date.now() + installLease
    while (!locked) {
      if (await validBinary(path, target.sha256, receipt)) return path
      try {
        // Publish the complete claim atomically. A crash before this link never holds the lock.
        await link(owner, lock)
        locked = true
      } catch (error) {
        // Network filesystems can lack hard links. Publication still uses atomic rename.
        if (['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EPERM'].includes(error.code)) break
        if (error.code !== 'EEXIST') throw error
        const other = await readFile(lock, 'utf8').catch(error => {
          if (!missing(error)) throw error
        })
        const pid = Number(/^\.download-(\d+)-/.exec(other)?.[1])
        const lockedAt = (await lstat(lock).catch(() => null))?.mtimeMs
        const expired = lockedAt !== undefined && Date.now() - lockedAt >= installLease
        if ((expired || (Number.isSafeInteger(pid) && pid > 0 && !alive(pid))) && (await readFile(lock, 'utf8').catch(() => '')) === other)
          await rm(lock, { force: true })
        // The atomic publication path also handles a stalled installer that still owns its claim.
        if (Date.now() >= deadline) break
        await delay(75)
      }
    }
    // The earlier installer may have published between the cache read and the claim.
    if (await validBinary(path, target.sha256, receipt)) return path
    const neutral = await mkdtemp(`${temp}${process.pid}-`)
    try {
      const temporary = join(stage, executable)
      await copyFile(await installRuntime(neutral, target), temporary)
      if (!(await validBinary(temporary, target.sha256, join(stage, 'verified'))))
        throw new Error(`Runtime executable checksum mismatch for ${version}.`)
      if (!locked && (await validBinary(path, target.sha256, receipt))) return path
      try {
        await rename(temporary, path)
      } catch (error) {
        // A concurrent installer may have published and opened the target on Windows.
        if (await validBinary(path, target.sha256, receipt)) return path
        throw error
      }
      if (await validBinary(path, target.sha256, receipt)) return path
      if (!locked && (await validBinary(path, target.sha256, receipt))) return path
      throw new Error(`The installed runtime changed during verification for ${version}.`)
    } finally {
      await rm(neutral, { recursive: true, force: true })
    }
  } finally {
    if (locked && (await readFile(lock, 'utf8').catch(() => '')) === claim) await rm(lock, { force: true })
    await rm(stage, { recursive: true, force: true })
  }
}

const downloads = new Map()

async function nativeRuntime() {
  if (!executable) throw new Error(`No Shift runtime for ${platform}.`)
  let release
  try {
    release = require('./native-runtime.json')
  } catch (error) {
    if (!missing(error) && error.code !== 'MODULE_NOT_FOUND') throw error
    // Checkout entry points use the development alias. They never download a release.
    const local = await installedPath()
    if (!local) throw new Error(`Install the development runtime alias ${alias} for this checkout.`)
    return local
  }
  const target = release[platform]
  if (!target || target.executable !== executable) throw new Error(`No Shift runtime for ${platform}.`)
  const parent = join(cacheRoot(), version, target.sha256)
  const path = join(parent, executable)
  const receipt = join(parent, '.verified')
  if (await validBinary(path, target.sha256, receipt)) return path
  const local = await installedPath()
  if (local && (await validBinary(local, target.sha256, join(parent, `.alias-${digest(local)}`)))) return local
  let pending = downloads.get(path)
  if (!pending) {
    pending = publishBinary(path, target, receipt).finally(() => downloads.delete(path))
    downloads.set(path, pending)
  }
  return pending
}

module.exports = nativeRuntime

if (require.main === module) {
  nativeRuntime()
    .then(path => {
      const child = spawn(path, process.argv.slice(2), { stdio: 'inherit', windowsHide: true })
      child.once('error', error => {
        console.error(error.message)
        process.exitCode = 1
      })
      child.once('exit', (code, signal) => {
        if (signal) process.kill(process.pid, signal)
        else process.exitCode = code ?? 1
      })
    })
    .catch(error => {
      console.error(error.message)
      process.exitCode = 1
    })
}
