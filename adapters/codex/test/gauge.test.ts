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
  async function report(window: number, tokens: number) {
    const info = { model_context_window: window, last_token_usage: { total_tokens: tokens } }
    await appendFile(transcript, `${JSON.stringify({ payload: { type: 'token_count', info } })}\n`)
    return sample(usage, transcript, false)
  }

  expect(await report(475_000, 20_000)).toBeNull()
  expect(status(usage)).toContain('Save reminder at 427K.')
  expect(await report(475_000, 299_999)).toBeNull()
  expect(await report(475_000, 300_000)).toBeNull()
  expect(await report(475_000, 426_999)).toBeNull()
  expect(await report(475_000, 427_000)).toContain('save your working letter now')
  expect(await report(258_400, 184_799)).toBeNull()
  expect(status(usage)).toContain('Save reminder at 210K.')
  expect(await report(258_400, 184_800)).toBeNull()
  expect(await report(258_400, 210_399)).toBeNull()
  expect(await report(258_400, 210_400)).toContain('save your working letter now')
  expect(await report(258_400, 211_000)).toBeNull()
  expect(await report(1_000_000, 212_000)).toBeNull()
  expect(status(usage)).toContain('Save reminder already given')
  expect(status(usage)).toContain('automatic threshold is unknown')
  expect(await report(1_000_000, 840_000)).toBeNull()
  await sample(usage, transcript, true)
  expect(await report(1_000_000, 20_000)).toBeNull()
  expect(status(usage)).toContain('Save reminder at 920K')
  expect(await report(1_000_000, 600_000)).toBeNull()
  expect(await report(1_000_000, 920_000)).toContain('save your working letter now')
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
    await appendFile(transcript, tokens(50000) + tokens(211137))
    expect(await sample(state, transcript, false, undefined, 'first')).toContain('save your working letter now')
    await appendFile(transcript, ending)
    expect(await sample(state, transcript, name === 'compact', undefined, 'next')).toBeNull()
    expect(state.offer).toBeUndefined()
  }
})

test('an interrupted hint survives large tool output and an incomplete cancellation record', async () => {
  const transcript = join(await scratch('codex-large-tool'), 'rollout')
  const usage = freshSample()
  for (const total_tokens of [60_000, 211_137]) {
    const info = { model_context_window: 258400, last_token_usage: { total_tokens } }
    await appendFile(transcript, `${JSON.stringify({ payload: { type: 'token_count', info } })}\n`)
  }
  expect(await sample(usage, transcript, false, undefined, 'first')).toContain('save your working letter now')
  const result = { type: 'response_item', payload: { type: 'function_call_output', output: 'a'.repeat(270000) } }
  await appendFile(transcript, `${JSON.stringify(result)}\n{"type":"event_msg","payload":{"type":"turn_aborted",`)
  expect(await sample(usage, transcript, false)).toBeNull()
  await appendFile(transcript, '"turn_id":"first"}}\n{"type":"event_msg","payload":{"type":"task_started"}}\n')
  expect(await sample(usage, transcript, false, undefined, 'second')).toContain('save your working letter now')
  expect(await sample(usage, transcript, false, undefined, 'second')).toBeNull()
})

test('one context update per sample uses the latest fill and yields to a shift reminder', async () => {
  const transcript = join(await scratch('codex-progress'), 'transcript')
  const usage = freshSample()
  const hints = { progress: true }
  async function report(...counts: number[]) {
    for (const total_tokens of counts) {
      const info = { model_context_window: 475_000, last_token_usage: { total_tokens } }
      await appendFile(transcript, `${JSON.stringify({ payload: { type: 'token_count', info } })}\n`)
    }
    return sample(usage, transcript, false, hints)
  }
  expect(await report(25_000, 74_999)).toBeNull()
  expect(await report(75_000, 125_000, 189_000)).toContain('~286K tokens left')
  expect(usage.offer).toBeUndefined()
  expect(await report(190_000)).toBeNull()
  expect(await report(250_000, 300_000, 350_000)).toContain('~125K tokens left')
  expect(await report(355_000)).toBeNull()
  expect(await report(375_000, 427_000)).toContain('save your working letter now')
  expect(await report(450_000)).toBeNull()
  expect(await sample(usage, transcript, true, hints)).toBeNull()
  expect(await report(40_000, 90_000)).toContain('~385K tokens left')
})

test('resizing the window does not replay a progress step absorbed by the reminder', async () => {
  for (const [window, base, crossing, next] of [
    [475_000, 27_000, 427_000, 1_000_000],
    [258_400, 11_000, 211_000, 475_000],
  ] as const) {
    const transcript = join(await scratch('codex-resize'), 'transcript')
    const usage = freshSample()
    async function report(model_context_window: number, total_tokens: number) {
      const info = { model_context_window, last_token_usage: { total_tokens } }
      await appendFile(transcript, `${JSON.stringify({ payload: { type: 'token_count', info } })}\n`)
      return sample(usage, transcript, false, { progress: true })
    }
    expect(await report(window, base)).toBeNull()
    expect(await report(window, crossing - 50_000)).toContain('Context estimate:')
    expect(await report(window, crossing)).toContain('save your working letter now')
    expect(await report(next, crossing)).toBeNull()
    const progress = await report(next, crossing + 50_000)
    expect(progress).toBeNull()
  }
})

test('an aborted save reminder releases its progress step', async () => {
  const transcript = join(await scratch('aborted-progress'), 'rollout')
  const state = freshSample()
  async function report(total_tokens: number) {
    const info = { model_context_window: 475_000, last_token_usage: { total_tokens } }
    await appendFile(transcript, JSON.stringify({ payload: { type: 'token_count', info } }) + '\n')
    return sample(state, transcript, false, { progress: true }, 'first')
  }
  expect(await report(10_000)).toBeNull()
  expect(await report(210_000)).toContain('Context estimate:')
  expect(await report(427_000)).toContain('save your working letter now')
  await appendFile(transcript, '{"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"first"}}\n')
  expect(await report(210_000)).toBeNull()
  expect(await report(260_000)).toContain('~215K tokens left')
})

test('an interrupted save reminder retries with the current support level', async () => {
  for (const level of [1, 2] as const) {
    const transcript = join(await scratch('level-retry'), 'rollout')
    const usage = freshSample()
    for (const total_tokens of [60_000, 211_137]) {
      const info = { model_context_window: 258400, last_token_usage: { total_tokens } }
      await appendFile(transcript, JSON.stringify({ payload: { type: 'token_count', info } }) + '\n')
    }
    await sample(usage, transcript, false, undefined, 'a', level)
    await appendFile(transcript, '{"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"a"}}\n')
    const next = level === 1 ? 2 : 1
    expect(await sample(usage, transcript, false, undefined, 'b', next)).toContain('save your working letter now')
    expect(await sample(usage, transcript, false, undefined, 'b', next)).toBeNull()
  }
})

test('a resize in the same sample or after cancellation cannot claim an undelivered final', async () => {
  const root = await scratch('codex-window')
  const row = (model_context_window: number, total_tokens: number) =>
    JSON.stringify({ payload: { type: 'token_count', info: { model_context_window, last_token_usage: { total_tokens } } } }) + '\n'
  for (const interrupted of [false, true]) {
    const transcript = join(root, String(interrupted))
    const state = freshSample()
    await appendFile(transcript, row(258_400, 10_000) + row(258_400, 211_000))
    if (interrupted) {
      expect(await sample(state, transcript, false, undefined, 'first')).toContain('save your working letter now')
      await appendFile(transcript, '{"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"first"}}\n')
    }
    await appendFile(transcript, row(475_000, 212_000))
    expect(await sample(state, transcript, false, undefined, 'second')).toBeNull()
    expect(status(state)).toContain('Save reminder at 427K')
    await appendFile(transcript, row(475_000, 300_000))
    expect(await sample(state, transcript, false)).toBeNull()
    await appendFile(transcript, row(475_000, 427_000))
    expect(await sample(state, transcript, false)).toContain('save your working letter now')
    await appendFile(transcript, '{"type":"event_msg","payload":{"type":"turn_aborted"}}\n' + row(1_000_000, 430_000))
    expect(await sample(state, transcript, false)).toBeNull()
    expect(state.gauge.hinted).toBeNull()
    await appendFile(transcript, row(1_000_000, 920_000))
    expect(await sample(state, transcript, false)).toContain('save your working letter now')
  }
})

test('cancelling a reminder on upgrade does not turn an old review into a delivery', async () => {
  const transcript = join(await scratch('old-review'), 'rollout')
  const state = freshSample()
  state.reading = { window: 475_000, tokens: 427_000, threshold: undefined }
  const prior = { hinted: 300_000, milestone: 'soft' }
  state.gauge = { ...state.gauge, base: 20_000, hinted: 410_000 }
  state.offer = { transcript, offset: 0, turn: 'old', text: 'Shift hint', prior }
  await appendFile(transcript, '{"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"old"}}\n')
  expect(await sample(state, transcript, false)).toContain('save your working letter now')
  expect(state.gauge.hinted).toBe(427_000)
  expect(await sample(state, transcript, false)).toBeNull()
})
