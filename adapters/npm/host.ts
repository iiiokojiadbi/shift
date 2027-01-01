#!/usr/bin/env -S bun --no-env-file --no-install
// Private, ordered pipe. The parent authenticates callers and supplies scope outside the tool arguments.
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { dispatch, object, token } from './host/session'

const version = 1
const limit = 8 * 1024 * 1024
const queue = new Map<string, Record<string, unknown>>()
let ready = false
let running = ''
let tail = Promise.resolve()

function reply(id: string | null, data: object) {
  const line = JSON.stringify({ id, ...data })
  return process.stdout.write(
    (Buffer.byteLength(line) > limit ? JSON.stringify({ id, error: 'Reply too large. Check any write before retrying.' }) : line) + '\n',
  )
}

function handle(line: string) {
  let id: string | null = null
  try {
    if (Buffer.byteLength(line) > limit) throw Error('Request too large.')
    const message: unknown = JSON.parse(line)
    if (!object(message) || !token(message.id)) throw Error('Expected a request ID.')
    id = message.id
    if (message.version !== version) throw Error('Expected Shift protocol version 1.')
    if (queue.has(id) || running === id) throw Error('Duplicate pending request ID.')
    if (message.op === 'hello') {
      ready = true
      return reply(id, {
        result: {
          version,
          capabilities: [
            'catalog',
            'context',
            'context-parts',
            'tool',
            'reference',
            'project',
            'boundary',
            'native',
            'pending',
            'waiting',
            'private-history',
            'ack',
            'cancel',
            'usage',
          ],
        },
      })
    }
    if (!ready) throw Error('Send hello first.')
    if (message.op === 'cancel') {
      if (!token(message.target)) throw Error('Expected a target request ID.')
      const stopped = queue.delete(message.target)
      if (stopped) reply(message.target, { error: 'Request cancelled.' })
      return reply(id, { result: { stopped } })
    }
    if (queue.size >= 32) throw Error('Shift queue full.')
    const key = id
    queue.set(key, message)
    tail = tail.then(async () => {
      if (queue.get(key) !== message) return
      queue.delete(key)
      running = key
      let sent: boolean
      try {
        sent = reply(key, { result: await dispatch(message) })
      } catch (error) {
        sent = reply(key, { error: error instanceof Error ? error.message : 'Shift operation failed.' })
      } finally {
        running = ''
      }
      if (!sent) await once(process.stdout, 'drain')
    })
  } catch (error) {
    reply(id, { error: error instanceof SyntaxError ? 'Invalid JSON.' : String(error) })
  }
}
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) handle(line)
await tail
