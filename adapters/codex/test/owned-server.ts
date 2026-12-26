// Socket servers ignore stdin. Only the test runner holds the write end
// of this pipe, so even an interrupted runner tells the owner to clean up.
export function ownedServer(command: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const owner = Bun.spawn([process.execPath, '--no-env-file', import.meta.path, ...command], {
    cwd,
    env,
    stdin: 'pipe',
    stdout: 'ignore',
    stderr: 'inherit',
  })
  let closing: Promise<void> | undefined
  async function close() {
    await owner.stdin.end()
    if ((await owner.exited) !== 0) throw Error('The test server stopped unexpectedly.')
  }
  return () => (closing ??= close())
}

if (import.meta.main) {
  // A CLI wrapper may wait for a native binary. Give them a private process
  // group on POSIX so escalation still reaches the server behind the wrapper.
  const group = process.platform !== 'win32'
  const server = Bun.spawn(process.argv.slice(2), { detached: group, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  async function terminate() {
    if (!group) {
      if (server.exitCode === null) server.kill()
      return
    }
    if (server.pid <= 1) throw Error('Missing server process group.')
    try {
      process.kill(-server.pid, 'SIGTERM')
      const deadline = Date.now() + 2000
      while (Date.now() < deadline) {
        await Bun.sleep(20)
        process.kill(-server.pid, 0)
      }
      process.kill(-server.pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }
  let closing: Promise<void> | undefined
  function stop() {
    closing ??= terminate()
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  process.stdin.once('end', stop).once('error', stop).resume()
  await server.exited
  // Also collect descendants if the wrapper exited before the test ended.
  await (closing ?? terminate())
  process.exit(closing ? 0 : 1)
}
