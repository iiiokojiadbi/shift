// Verify the built archives and exercise the installed runtime through npm and both JavaScript engines.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { embeddedTargets, type NpmManifest, platformBuild } from './native-packages'
import { sha256 } from './stage-beads'

const output = process.argv[2]
if (!output) throw new Error('Usage: bun scripts/check-packed-npm.ts <pack-output>')
const artifacts = resolve(output)
const root = resolve(import.meta.dirname, '..')
const manifest: NpmManifest = await Bun.file(join(root, 'adapters/npm/package.json')).json()
const filename = (version: string) => `${manifest.name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`
const main = join(artifacts, filename(manifest.version))
const base = join(tmpdir(), 'shift')
await mkdir(base, { recursive: true })
const work = await mkdtemp(join(base, 'packed-npm-check-'))
const tar = (...args: string[]) => execFileSync('tar', args)
async function extract(archive: string, directory: string) {
  await mkdir(directory, { recursive: true })
  tar('-xzf', archive, '-C', directory)
  return join(directory, 'package')
}

try {
  const packageDir = await extract(main, join(work, 'plugins'))
  const own = await Bun.file(join(packageDir, 'package.json')).json()
  const release = await Bun.file(join(packageDir, 'native-runtime.json')).json()
  const claude = await Bun.file(join(packageDir, '.claude-plugin/plugin.json')).json()
  const codex = await Bun.file(join(packageDir, '.codex-plugin/plugin.json')).json()
  assert.equal(claude.version, own.version)
  assert.equal(codex.version, own.version)
  assert.deepEqual(own.pi.extensions, ['./index.ts'])
  assert.equal(own.exports['./server'], './server.ts')
  assert.match(own.gitHead, /^[a-f0-9]{40}$/)
  assert.equal(codex.hooks, './codex/hooks/hooks.json')
  assert.equal(codex.skills, './codex/skills/')
  for (const name of [
    claude.types,
    'hooks/hooks.json',
    codex.hooks,
    codex.skills,
    codex.mcpServers,
    'native.cjs',
    'runtime.js',
    'index.ts',
    'server.ts',
  ])
    assert.ok(await stat(join(packageDir, name)))
  assert.deepEqual(Object.keys(release).sort(), embeddedTargets.map(target => platformBuild(target, manifest).tag).sort())

  let selected:
    | { archive: string; name: string; version: string; executable: string; binary: string; integrity: string; sha256: string }
    | undefined
  for (const target of embeddedTargets) {
    const platform = platformBuild(target, manifest)
    const archive = join(artifacts, filename(platform.version))
    const variant = await extract(archive, join(work, platform.tag))
    const info = await Bun.file(join(variant, 'package.json')).json()
    const runtime = release[platform.tag]
    assert.deepEqual((await readdir(variant)).sort(), ['LICENSE', 'package.json', platform.executable])
    assert.deepEqual(
      [info.name, info.version, info.os, info.cpu, info.gitHead],
      [own.name, platform.version, [platform.os], [platform.cpu], own.gitHead],
    )
    assert.equal(runtime.executable, platform.executable)
    assert.equal((await stat(archive)).size, runtime.size)
    const integrity = `sha512-${createHash('sha512')
      .update(await readFile(archive))
      .digest('base64')}`
    assert.equal(runtime.integrity, integrity)
    const binary = join(variant, platform.executable)
    assert.equal(await sha256(binary), runtime.sha256)
    if (platform.tag === `${process.platform}-${process.arch}`) {
      selected = {
        archive,
        name: own.name,
        version: platform.version,
        executable: platform.executable,
        binary,
        integrity,
        sha256: runtime.sha256,
      }
    }
  }
  assert.ok(selected, 'Use a supported runtime platform for the install checks.')
  const native = selected
  const project = join(work, 'project & args')
  const temp = join(work, 'temporary')
  await Promise.all([mkdir(project), mkdir(temp)])
  await writeFile(join(project, '.npmrc'), 'offline=true\n')
  const alt = join(work, 'altered')
  const badPackage = await extract(native.archive, alt)
  await writeFile(join(badPackage, native.executable), 'Different runtime bytes')
  const altered = join(work, 'altered.tgz')
  tar('-czf', altered, '-C', alt, 'package')
  const alteredIntegrity = `sha512-${createHash('sha512')
    .update(await readFile(altered))
    .digest('base64')}`

  const mockVersion = own.version === '0.0.0' ? '0.0.1' : '0.0.0'
  const wrongAlias = join(work, 'plugins', 'node_modules', `${own.name}-runtime-${process.platform}-${process.arch}`)
  await mkdir(wrongAlias, { recursive: true })
  await writeFile(join(wrongAlias, 'package.json'), JSON.stringify({ name: own.name, version: mockVersion }))
  const shim = join(packageDir, 'native.cjs')
  const npmrc = join(work, 'user.npmrc')
  const globalconfig = join(work, 'global.npmrc')
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TMPDIR: temp,
    SHIFT_RUNTIME_CACHE: join(work, 'runtime-cache'),
    npm_config_userconfig: npmrc,
    npm_config_globalconfig: globalconfig,
    npm_config_cache: join(work, 'npm-cache'),
    npm_config_fetch_retries: '0',
    npm_config_update_notifier: 'false',
  }
  delete env.HC_TERMINAL_ID
  delete env.HC_PARENT
  let variantRequests = 0
  let downloads = 0
  let corrupted = true
  let blocked: Promise<void> | undefined
  let onDownload: (() => void) | undefined
  const registry = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.headers.get('authorization') !== 'Bearer fixture-token')
        return new Response('Missing fixture authorization', { status: 401 })
      const path = decodeURIComponent(new URL(request.url).pathname)
      if (path === '/runtime.tgz') {
        downloads++
        onDownload?.()
        await blocked
        return new Response(Bun.file(corrupted ? altered : native.archive))
      }
      if (path !== `/${own.name}` && path !== `/${own.name}/${native.version}`) return new Response('Unknown package', { status: 404 })
      variantRequests++
      const published = {
        name: own.name,
        version: native.version,
        dist: { tarball: new URL('/runtime.tgz', request.url).href, integrity: corrupted ? alteredIntegrity : native.integrity },
      }
      return Response.json(
        path.endsWith(`/${native.version}`)
          ? published
          : {
              name: own.name,
              'dist-tags': { latest: own.version },
              versions: { [native.version]: published },
            },
      )
    },
  })
  await writeFile(
    npmrc,
    `${own.name.split('/')[0]}:registry=${registry.url}\n//${registry.url.host}/:_authToken=fixture-token\nprefer-online=true\n`,
  )
  await writeFile(globalconfig, '')
  const command = ['node', shim, project, 'version']
  const getPath = [
    'node',
    '-e',
    'require(process.argv[1])().then(console.log).catch(e => { console.error(e.message); process.exitCode = 1 })',
    shim,
  ]
  function run(argv: string[], extra: Record<string, string> = {}, cwd = project, input?: string) {
    return Bun.spawn(argv, {
      cwd,
      env: { ...env, ...extra },
      stdin: input === undefined ? 'ignore' : new Blob([input]),
      stdout: 'pipe',
      stderr: 'pipe',
    })
  }
  async function result(child: ReturnType<typeof run>) {
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    return { code, stdout, stderr }
  }
  async function succeeded(child: ReturnType<typeof run>) {
    const done = await result(child)
    assert.equal(done.code, 0, done.stderr)
    return done.stdout
  }
  try {
    await succeeded(run(['bun', '-e', 'require(process.argv[1])', shim]))
    assert.equal(variantRequests, 0, 'Loading the runtime module must leave npm alone.')
    const bad = await result(run(command))
    assert.notEqual(bad.code, 0)
    assert.match(bad.stderr, /EINTEGRITY|integrity checksum failed/i)

    corrupted = false
    const coldRequests = downloads
    const cold = { npm_config_cache: join(work, 'npm-cache-cold') }
    const times = performance.now()
    const [left, right] = await Promise.all([succeeded(run(getPath, cold)), succeeded(run(getPath, cold))])
    assert.equal(left, right)
    assert.equal(downloads - coldRequests, 1, 'Concurrent processes must share a cold install.')
    console.log(`Concurrent cold resolve: ${downloads - coldRequests} archive request(s), ${Math.round(performance.now() - times)} ms`)
    const path = left.trim()
    assert.equal(await sha256(path), native.sha256)
    const beforeWarm = downloads
    const start = performance.now()
    assert.equal(await succeeded(run(getPath, { npm_config_offline: 'true' })), left)
    const noHash = `require('node:fs/promises').open = async () => { throw new Error('Warm resolution opened the executable') }; ${getPath[2]}`
    assert.equal(await succeeded(run(['node', '-e', noHash, shim], { npm_config_offline: 'true' })), left)
    assert.equal(await succeeded(run(['bun', '-e', noHash, shim], { npm_config_offline: 'true' })), left)
    const store = join(packageDir, 'store.ts')
    assert.match(
      await succeeded(
        run(
          [
            'bun',
            '-e',
            `const { nodeStore } = await import(${JSON.stringify(store)}); console.log(await nodeStore.beads(process.cwd(), ['version']))`,
          ],
          { npm_config_offline: 'true' },
        ),
      ),
      /\b1\.3\.4\b/,
    )
    assert.match(await succeeded(run(command, { npm_config_offline: 'true' })), /\b1\.3\.4\b/)
    assert.equal(downloads, beforeWarm)
    console.log(`Offline resolution and runtime calls from fresh Node/Bun processes: ${Math.round(performance.now() - start)} ms`)

    await writeFile(path, 'Tampered cached binary')
    const unavailable = await result(run(command, { npm_config_cache: join(work, 'offline-cache'), npm_config_offline: 'true' }))
    assert.notEqual(unavailable.code, 0)
    assert.match(unavailable.stderr, /Could not obtain the Shift runtime/)
    assert.equal(downloads, beforeWarm)
    await succeeded(run(command, cold))
    assert.equal(await sha256(path), native.sha256)

    const aliasPackage = join(work, 'plugins', 'node_modules', `${own.name}-runtime-${process.platform}-${process.arch}`)
    await writeFile(join(aliasPackage, 'package.json'), JSON.stringify({ name: own.name, version: native.version }))
    const local = join(aliasPackage, native.executable)
    await copyFile(native.binary, local)
    await chmod(local, 0o755)
    const data = { SHIFT_RUNTIME_CACHE: join(work, 'alias-cache'), npm_config_offline: 'true' }
    assert.equal((await succeeded(run(getPath, data))).trim(), local)
    await rm(aliasPackage, { recursive: true })

    let requestStarted!: () => void
    const requested = new Promise<void>(done => {
      requestStarted = done
    })
    let resume!: () => void
    blocked = new Promise<void>(done => {
      resume = done
    })
    onDownload = requestStarted
    const killedEnv = { SHIFT_RUNTIME_CACHE: join(work, 'after-kill'), npm_config_cache: join(work, 'npm-cache-kill') }
    const killed = run(getPath, killedEnv)
    await Promise.race([
      requested,
      killed.exited.then(code => {
        throw new Error(`The downloader exited before the kill probe: ${code}`)
      }),
    ])
    killed.kill('SIGKILL')
    await killed.exited
    resume()
    blocked = undefined
    onDownload = undefined
    const recovered = (await succeeded(run(getPath, killedEnv))).trim()
    assert.equal(await sha256(recovered), native.sha256)
    assert.deepEqual(
      (await readdir(temp)).filter(name => name.startsWith('shift-pack-')),
      [],
    )

    const noLinks = [...getPath]
    noLinks[2] = `require('node:fs/promises').link = async () => { throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' }) }; ${getPath[2]}`
    const fallback = { ...cold, SHIFT_RUNTIME_CACHE: join(work, 'no-hardlinks') }
    const fallbackPaths = await Promise.all([succeeded(run(noLinks, fallback)), succeeded(run(noLinks, fallback))])
    assert.equal(fallbackPaths[0], fallbackPaths[1])
    assert.equal(await sha256(fallbackPaths[0]?.trim() ?? ''), native.sha256)

    const expiredCache = join(work, 'expired-lease')
    const expiredRoot = join(expiredCache, native.version, native.sha256)
    await mkdir(expiredRoot, { recursive: true })
    const lease = join(expiredRoot, '.install')
    await writeFile(lease, `.download-${process.pid}-stale`)
    const expired = new Date(Date.now() - 180_000)
    await utimes(lease, expired, expired)
    const afterLease = await succeeded(run(getPath, { ...cold, SHIFT_RUNTIME_CACHE: expiredCache }))
    assert.equal(await sha256(afterLease.trim()), native.sha256)
    assert.ok(!(await readdir(expiredRoot)).includes('.install'))

    // Exercise the exact shipped shell declaration from a project whose Bun files would poison a cold startup.
    const profile = join(work, 'codex-profile')
    await mkdir(join(project, '.shift'))
    await writeFile(join(project, '.shift', 'board.md'), '## Goal\n- Test installed hooks\n\n## Current focus\nVerify the fixture.')
    await writeFile(join(project, '.env'), 'npm_config_offline=true\n')
    await writeFile(join(project, 'bunfig.toml'), 'Fixture deliberately invalid TOML [\n')
    const hooks = (await Bun.file(join(packageDir, codex.hooks)).json()).hooks
    const mcp = (await Bun.file(join(packageDir, codex.mcpServers)).json()).mcpServers.shift
    const hookEnv = {
      CODEX_HOME: profile,
      PLUGIN_ROOT: packageDir,
      SHIFT_RUNTIME_CACHE: join(work, 'hook-cache'),
      npm_config_cache: join(work, 'hook-npm'),
    }
    async function hook(event: string, prompt?: string) {
      const declaration = hooks[event][0].hooks[0]
      assert.match(declaration.commandWindows, /--no-env-file --cwd "%PLUGIN_ROOT%"/)
      const input = { session_id: 'packed-hook', hook_event_name: event, cwd: project, prompt }
      return JSON.parse(await succeeded(run(['/bin/sh', '-c', declaration.command], hookEnv, project, JSON.stringify(input))))
    }
    const tasks = await hook('UserPromptSubmit', '$shift:tasks')
    assert.equal(tasks.continue, false)
    assert.match(tasks.stopReason, /Run \.\/\.shift\/bin\/shift-task/)
    assert.ok(await stat(join(project, '.shift/bin/shift-task')))
    await hook('SessionStart')
    const message = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'shift_setup', arguments: { section: 'runtime' }, _meta: { threadId: 'packed-hook' } },
    })
    const mcpResult = await succeeded(run([mcp.command, ...mcp.args], hookEnv, resolve(packageDir, mcp.cwd), `${message}\n`))
    assert.match(mcpResult, /\b1\.3\.4\b/)
  } finally {
    registry.stop(true)
  }
  console.log('Unified tarball, all five platform artifacts and native runtime recovery verified.')
} finally {
  await rm(work, { recursive: true, force: true })
}
