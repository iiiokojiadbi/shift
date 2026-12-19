import { join } from 'node:path'

const worker = join(import.meta.dirname, 'archive-worker.mjs')

// One lane per server keeps large messages out of the IPC backlog. A write may
// have committed before a failure, so only unsent work can move to a new child.
export function webArchive({ timeout = 150000, maxRss = 256 * 1024 * 1024, maxBytes = 64 * 1024 * 1024, spawn = Bun.spawn } = {}) {
  const queue = []
  let child, active
  let closed = false,
    retiring = false,
    bytes = 0,
    serial = 0

  function finish(job, error, result) {
    clearTimeout(job.timer)
    job.signal?.removeEventListener('abort', job.cancel)
    bytes -= job.bytes
    if (job === active) active = undefined
    else queue.splice(queue.indexOf(job), 1)
    if (error) job.reject(error)
    else job.resolve(result)
  }

  function retire() {
    if (!child || retiring) return
    retiring = true
    child.kill('SIGKILL')
  }

  function onExit() {
    child = undefined
    retiring = false
    if (active) finish(active, Error('Workspace archive process exited'))
    dispatch()
  }

  function ipc(reply, sender) {
    if (sender !== child || retiring) return
    if (!active || active.id !== reply.id) {
      retire()
      return
    }
    finish(active, reply.error ? Error(reply.error) : null, reply.result)
    // The reply is already in the server. Reclaim an unusually large working
    // set between calls without keeping a second process alive.
    if (reply.rss > maxRss) retire()
    else dispatch()
  }

  function dispatch() {
    while (!closed && !active && !retiring && queue.length) {
      const job = queue[0]
      if (job.deadline <= performance.now()) {
        finish(job, Error('Workspace archive request timed out'))
        continue
      }
      try {
        if (!child) {
          child = spawn([process.execPath, '--no-env-file', '--no-install', worker], {
            cwd: import.meta.dirname,
            env: { ...process.env },
            stdin: 'ignore',
            stdout: 'ignore',
            stderr: 'inherit',
            windowsHide: true,
            ipc,
            onExit,
          })
          // Synchronous startup can use up the remaining time before timers run.
          continue
        }
        active = queue.shift()
        child.send(job.message)
      } catch (error) {
        retire()
        finish(job, error)
      }
    }
  }

  function call(project, root, request, signal) {
    return new Promise((resolve, reject) => {
      if (closed) throw Error('Workspace archive is closed')
      signal?.throwIfAborted()
      const size = Buffer.byteLength(request) + Buffer.byteLength(root)
      if (queue.length >= 64 || bytes + size > maxBytes) throw Error('Workspace archive queue is full')
      const id = ++serial
      const job = {
        id,
        message: { id, project, root, request },
        bytes: size,
        resolve,
        reject,
        signal,
        deadline: performance.now() + timeout,
      }
      if (signal) {
        job.cancel = () => {
          if (job !== active) finish(job, signal.reason)
        }
        signal.addEventListener('abort', job.cancel)
      }
      job.timer = setTimeout(() => {
        if (job === active) retire()
        finish(job, Error('Workspace archive request timed out'))
      }, timeout)
      bytes += size
      queue.push(job)
      dispatch()
    })
  }

  function close() {
    closed = true
    const error = Error('Workspace archive is closed')
    if (active) finish(active, error)
    while (queue.length) finish(queue[0], error)
    retire()
    return child?.exited
  }

  return { call, close }
}
