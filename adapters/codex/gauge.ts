import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import {
  contextProgress,
  DEFAULT_SETTINGS,
  finalAt,
  FRESH_GAUGE,
  type Gauge,
  identifyHint,
  letGoGauge,
  type Reading,
  renderStatus,
  shiftHint,
} from '../../core/src'
import { fields } from './protocol'

const SAMPLE_BYTES = 256 * 1024

type Offer = {
  level?: 1 | 3
  transcript: string
  offset: number
  turn?: string
  text: string
  prior?: Pick<Gauge, 'hinted' | 'milestone' | 'progressAt'>
}
export type Sample = { gauge: Gauge; reading: Reading; offset: number; transcript?: string; offer?: Offer }

// A resumed thread may already be writing a different rollout. Look just past the
// hook that offered the hint, before trusting a cancellation from a later turn.
async function offeredHint(offer: Offer) {
  const info = await stat(offer.transcript).catch(() => null)
  if (!info || info.size < offer.offset) return 'unknown'
  if (info.size === offer.offset) return 'pending'
  const stream = createReadStream(offer.transcript, { start: offer.offset, end: info.size - 1, encoding: 'utf8' })
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      // The final JSONL record can still be in flight. Resume at its start on the next hook.
      const after = offer.offset + Buffer.byteLength(line) + 1
      if (after > info.size) break
      offer.offset = after
      if (!line.includes('"event_msg"') && !line.includes('"response_item"') && !line.includes('"compacted"')) continue
      try {
        const row = JSON.parse(line)
        const item = fields(row.payload)
        if (row.type === 'compacted') return 'settled'
        if (
          row.type === 'response_item' &&
          (item.role === 'assistant' || item.type === 'function_call' || item.type === 'custom_tool_call')
        )
          return 'settled'
        if (row.type !== 'event_msg') continue
        if (item.type === 'task_complete' || item.type === 'task_started') return 'settled'
        if (item.type === 'turn_aborted') return !offer.turn || offer.turn === item.turn_id ? 'retry' : 'settled'
      } catch {
        // Ignore malformed records.
      }
    }
    return 'pending'
  } catch {
    return 'unknown'
  } finally {
    stream.destroy()
  }
}

// Token events give usable capacity. Keep reminder targets separate from the unknown automatic threshold.
function windowTargets(window: number) {
  switch (window) {
    case 258_400:
      return { soft: null, final: 205_632 }
    case 475_000:
      return { soft: 300_000, final: 410_000 }
    default:
      return undefined
  }
}

export function usageReading(previous: Reading, gauge: Gauge, tokens: number, window: number) {
  const reading: Reading = { tokens, window, threshold: undefined, hintTargets: windowTargets(window) }
  // Migrate the claimed reminder against the old window. Older single-target checkpoints
  // used a lower final target, but never issued a soft reminder in that window.
  const old = previous.window || window
  const targets = windowTargets(old)
  const final = targets?.soft === null ? 0 : (targets?.final ?? finalAt(old))
  return { reading, gauge: identifyHint(gauge, final) }
}

export function freshSample(): Sample {
  return { gauge: FRESH_GAUGE, reading: { tokens: undefined, window: 0, threshold: undefined }, offset: 0 }
}

export function status({ gauge, reading }: Sample, softHints = true, level: 1 | 3 = 3) {
  return renderStatus(gauge, {
    ...reading,
    level,
    hintTargets: reading.threshold === undefined ? windowTargets(reading.window) : undefined,
    softHints,
  })
}

// The checkpoint ties the reading and the outstanding hint to their own rollout offsets.
// Skip long tool results by seeking to the tail and retry an incomplete last record on the next call.
export async function sample(
  state: Sample,
  transcript: string,
  reset: boolean,
  hints = DEFAULT_SETTINGS.hints,
  turn?: string,
  level: 1 | 3 = 3,
) {
  const handle = await open(transcript, 'r').catch(() => null)
  if (!handle) return null
  let hint: string | null = null
  let measured = false
  let retry = false
  try {
    const { size } = await handle.stat()
    if (state.transcript && state.transcript !== transcript) state.offset = 0
    state.transcript = transcript
    state.reading.level = level
    if (reset) {
      delete state.offer
      state.gauge = letGoGauge(false)
      state.offset = size
      state.reading.tokens = undefined
    }
    if (state.offer) {
      const result = await offeredHint(state.offer)
      if (result === 'retry') {
        // The cancelled turn never received this reminder. Re-evaluate it with the
        // latest window, retaining a soft reminder delivered on an earlier turn.
        const { hinted, milestone, progressAt } = state.offer.prior ?? { hinted: null }
        state.gauge = { ...state.gauge, hinted, milestone, progressAt }
        retry = true
      }
      if (result !== 'pending' || state.offer.transcript !== transcript) delete state.offer
    }
    const start = Math.max(size < state.offset ? 0 : state.offset, size - SAMPLE_BYTES)
    const bytes = Buffer.alloc(size - start)
    if (bytes.length) {
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, start)
      const newline = bytes.subarray(0, bytesRead).lastIndexOf(10)

      for (const line of bytes.toString('utf8', 0, newline + 1).split('\n')) {
        if (!line.includes('"token_count"')) continue
        try {
          const payload = fields(JSON.parse(line).payload)
          if (payload.type !== 'token_count') continue
          const info = fields(payload.info)
          const tokens = fields(info.last_token_usage).total_tokens
          if (typeof tokens !== 'number' || typeof info.model_context_window !== 'number' || info.model_context_window <= 0) continue
          Object.assign(state, usageReading(state.reading, state.gauge, tokens, info.model_context_window))
          state.reading.level = level
          measured = true
          // Intermediate rows can start a stretch. Only the last one can deliver a reminder.
          if (state.gauge.base === null || tokens < (state.gauge.hinted ?? state.gauge.base)) {
            delete state.offer
            state.gauge = shiftHint(state.gauge, state.reading).gauge
          }
        } catch {
          /* The first line of a bounded tail can be partial. */
        }
      }
      state.offset = start + newline + 1
    }
    if (measured || retry) {
      const { hinted, milestone, progressAt } = state.gauge
      const next = shiftHint(state.gauge, { ...state.reading, level, softHints: hints.soft })
      state.gauge = next.gauge
      hint = next.text
      if (hint)
        state.offer = { level, transcript, offset: size, text: hint, prior: { hinted, milestone, progressAt }, ...(turn ? { turn } : {}) }
    }
    // Progress only describes the latest sample. Never retry an old estimate or displace a shift reminder.
    if (measured && hints.progress) {
      const progress = contextProgress(state.gauge, state.reading)
      state.gauge = progress.gauge
      hint ??= progress.text
    }
  } finally {
    await handle.close()
  }
  return hint
}
