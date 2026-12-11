import { afterAll, expect, test } from 'bun:test'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, scratch } from '../../npm/test/scratch'
import { freshSample, sample, status } from '../gauge'

afterAll(cleanup)

test('transcript reminders and status follow the usable window when it changes', async () => {
  const root = await scratch('codex-hints')
  const usage = freshSample()
  const transcript = join(root, 'transcript')
  async function report(window: number, tokens: number, softHints = true) {
    const info = { model_context_window: window, last_token_usage: { total_tokens: tokens } }
    await appendFile(transcript, `${JSON.stringify({ payload: { type: 'token_count', info } })}\n`)
    return sample(usage, transcript, false, softHints)
  }

  expect(await report(475_000, 20_000)).toBeNull()
  expect(status(usage)).toContain('next soft hint at 300K; final at 410K')
  expect(await report(475_000, 299_999)).toBeNull()
  expect(await report(475_000, 300_000)).toContain('grown by 280K')
  expect(await report(475_000, 409_999)).toBeNull()
  expect(await report(475_000, 410_000)).toContain('Shift now')
  expect(await report(258_400, 184_799)).toBeNull()
  expect(status(usage)).toContain('no soft hint')
  expect(await report(258_400, 184_800)).toBeNull()
  expect(await report(258_400, 205_631)).toBeNull()
  expect(await report(258_400, 205_632)).toContain('Shift now')
  expect(await report(258_400, 208_000)).toBeNull()
  expect(await report(1_000_000, 210_000)).toBeNull()
  expect(status(usage)).toContain('final at 840K')
  expect(status(usage, false)).toContain('no soft hint before the final')
  expect(await report(1_000_000, 600_000, false)).toBeNull()
  expect(await report(1_000_000, 840_000, false)).toContain('Shift now')
})

test('a completed turn, an unrelated cancellation or a compaction retires the offered hint', async () => {
  const root = await scratch('codex-retry')
  const event = (payload: unknown) => `${JSON.stringify({ type: 'event_msg', payload })}\n`
  const tokens = (count: number) =>
    event({ type: 'token_count', info: { model_context_window: 258400, last_token_usage: { total_tokens: count } } })
  for (const [name, ending] of [
    ['complete', event({ type: 'task_complete', turn_id: 'first' })],
    ['other', event({ type: 'turn_aborted', turn_id: 'second' })],
    ['compact', event({ type: 'turn_aborted', turn_id: 'first' })],
  ] as const) {
    const state = freshSample()
    const transcript = join(root, name)
    await appendFile(transcript, tokens(50000) + tokens(206137))
    expect(await sample(state, transcript, false, true, 'first')).toContain('Shift now')
    await appendFile(transcript, ending)
    expect(await sample(state, transcript, name === 'compact', true, 'next')).toBeNull()
    expect(state.offer).toBeUndefined()
  }
})

test('an interrupted hint survives large tool output and an incomplete cancellation record', async () => {
  const transcript = join(await scratch('codex-large-tool'), 'rollout')
  const usage = freshSample()
  for (const total_tokens of [60_000, 206_137]) {
    const info = { model_context_window: 258400, last_token_usage: { total_tokens } }
    await appendFile(transcript, `${JSON.stringify({ payload: { type: 'token_count', info } })}\n`)
  }
  expect(await sample(usage, transcript, false, true, 'first')).toContain('Shift now')
  const result = { type: 'response_item', payload: { type: 'function_call_output', output: 'a'.repeat(270000) } }
  await appendFile(transcript, `${JSON.stringify(result)}\n{"type":"event_msg","payload":{"type":"turn_aborted",`)
  expect(await sample(usage, transcript, false)).toBeNull()
  await appendFile(transcript, '"turn_id":"first"}}\n{"type":"event_msg","payload":{"type":"task_started"}}\n')
  expect(await sample(usage, transcript, false, true, 'second')).toContain('Shift now')
  expect(await sample(usage, transcript, false, true, 'second')).toBeNull()
})
