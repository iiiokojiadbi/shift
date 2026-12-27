import { MOD } from '../layout'
import { formatK } from '../markdown'
import { NATIVE_CUE, NOTE_KINDS, UNASSISTED_HINT } from '../texts/prompts'
import type { Gauge, NativeSnapshot, Reading } from '../types'

// A model may publish both a total window and a separate input cap. Reserve output
// against the total only, never against an already reduced input limit.
export function promptBudget(window: number, maxOutput?: number): number | undefined {
  if (!Number.isSafeInteger(window) || !maxOutput || !Number.isSafeInteger(maxOutput) || maxOutput <= 0 || maxOutput >= window) return
  return window - maxOutput
}

// Report only measured thresholds as host policy. A fallback budget changes
// the reminder target, not the host reading or its reported state.
function reminderLimit({ threshold, window, inputBudget }: Reading): number {
  if (threshold !== undefined) return threshold ?? window
  return measuredThreshold(window, inputBudget) ?? window
}

const SAVE_MARGIN = 0.08

function windowTarget(window: number) {
  const reserve = Math.min(window * 0.2, Math.max(48_000, window * SAVE_MARGIN))
  return Math.max(1, Math.round(window - reserve))
}

function saveTarget(reading: Reading) {
  const { window, threshold, preparation } = reading
  if (!threshold) return windowTarget(reminderLimit(reading))
  const marker = measuredThreshold(threshold, preparation)
  if (marker && marker < threshold) return marker

  // The host already reserved space. Apply the 48K margin only to the full window.
  const beforeCompaction = Math.max(1, Math.round(threshold * (1 - SAVE_MARGIN)))
  return Math.min(beforeCompaction, windowTarget(window))
}

function start(gauge: Gauge, reading: Reading): Gauge {
  const base = gauge.base ?? reading.tokens
  if (base === undefined || (gauge.base !== null && gauge.startedHigh !== undefined)) return gauge
  return { ...gauge, base, startedHigh: base >= saveTarget(reading) }
}

function reminderAt(gauge: Gauge, reading: Reading) {
  const target = saveTarget(reading)
  const { base, startedHigh } = start(gauge, reading)
  // A lower limit on a later reading must not turn an ordinary start into a high one.
  if (!startedHigh || base === null || base < target) return target
  const limit = reminderLimit(reading)
  // A retained tail may already be above the target after replacement.
  const growth = Math.min(limit * 0.05, (limit - base) / 2)
  return base + Math.max(1, Math.round(growth))
}

export const FRESH_GAUGE: Gauge = { base: null, hinted: null, unassisted: false, growth: {}, whole: false }

// Where a row of the history came from, as hints name it.
export const SOURCES = {
  responses: 'your responses',
  owner: "the user's messages",
  attachments: 'attachments and reminders',
  tools: 'tool results',
} as const

// A history smaller than the base or the last hint was let go by a way the mod did not see (a cleared session, a
// compaction it was not told of): counting from the old base would put the next hint far off, so it starts again here.
function rebased(previous: Gauge, tokens: number, reading: Reading): Gauge {
  const gauge = normalizeGauge(previous)
  const floor = gauge.hinted ?? gauge.base
  if (floor === null || tokens >= floor) return gauge.base === null ? gauge : start(gauge, reading)
  const { progressAt: _previous, offeredProgress: _offer, offeredHint: _hint, ...rest } = gauge
  return start({ ...rest, base: null, hinted: null, growth: {} }, reading)
}

// A saved review suggestion from before the single reminder did not ask for
// a letter. Retain an actual delivery across upgrades and later limit changes.
export function normalizeGauge(gauge: Gauge): Gauge {
  if (!('milestone' in gauge)) return gauge
  const { milestone, ...rest } = gauge
  return milestone === 'soft' ? { ...rest, hinted: null } : rest
}

// Only a positive boundary inside this reading's window is usable.
export function measuredThreshold(window: number, value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 && value <= window ? value : undefined
}

function automatic(threshold: Reading['threshold']): string {
  if (threshold === null) return 'automatic history replacement is off'
  if (threshold === undefined) return 'the automatic threshold is unknown and the harness may let go earlier than the window suggests'
  return `the harness lets the history go by itself at ${formatK(threshold)}`
}

const PROGRESS_STEP = 50_000
export const PROGRESS_PREFIX = 'Context estimate: '

// Keep progress separate from the save reminder. A late sample consumes all the steps it crossed.
export function contextProgress(gauge: Gauge, reading: Reading) {
  const { tokens, window, threshold } = reading
  const limit = threshold ?? window
  const base = gauge.base
  if (!(limit > 0) || base === null || tokens === undefined || tokens < base + PROGRESS_STEP) return { gauge, text: null }
  const progressAt = base + Math.floor((tokens - base) / PROGRESS_STEP) * PROGRESS_STEP
  if (progressAt <= Math.max(gauge.progressAt ?? 0, gauge.offeredProgress ?? 0)) return { gauge, text: null }
  // A reminder consumes this crossing even if the window later changes.
  const next = { ...gauge, progressAt }
  if (gauge.hinted !== null || !(limit > tokens)) return { gauge: next, text: null }
  const until =
    threshold === null
      ? 'in the reported window (automatic history replacement is off)'
      : threshold === undefined
        ? 'in the reported window (automatic threshold unknown)'
        : 'until the automatic threshold'
  const text = `${PROGRESS_PREFIX}~${formatK(limit - tokens)} tokens left ${until}. Update Next if plans change.`
  return { gauge: next, text }
}

// A save reminder takes precedence over a progress estimate at the same reading.
export function shiftHint(current: Gauge, reading: Reading): { gauge: Gauge; text: string | null } {
  const { tokens, window, threshold } = reading
  // A confirmed automatic replacement can precede the first usage reading of the new history.
  if (current.unassisted) return { gauge: { ...start(current, reading), unassisted: false }, text: UNASSISTED_HINT }
  if (tokens === undefined) return { gauge: current, text: null }
  const limit = threshold ?? window
  if (!(limit > 0)) return { gauge: current, text: null }
  const gauge = rebased(current, tokens, reading)
  if (gauge.base === null) return { gauge: start(gauge, reading), text: null }
  if (gauge.hinted !== null || gauge.offeredHint?.reminder) return { gauge, text: null }
  if (tokens >= reminderAt(gauge, reading)) {
    const hinted = { ...gauge, hinted: tokens }
    return {
      gauge: reading.progress ? contextProgress(hinted, reading).gauge : hinted,
      text: saveReminder(tokens, limit, gauge.growth, reading),
    }
  }

  return reading.progress ? contextProgress(gauge, reading) : { gauge, text: null }
}

const SAVE_ACTION =
  'Check the board and save your working letter now. Keep working and update Next if plans change. Do not call shift for this reminder.'

// Some hosts retain Shift messages rather than a gauge. Identify the complete
// tagged reminder, including its action, so a review or estimate cannot count.
export function retainedReminder(content: unknown): number | undefined {
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block?.type !== 'text' || typeof block.text !== 'string') continue
      const found = retainedReminder(block.text)
      if (found !== undefined) return found
    }
    return
  }
  if (typeof content !== 'string') return
  const prefix = `<${MOD} note="${NOTE_KINDS.hint}">\nShift hint: `
  const at = content.lastIndexOf(prefix)
  if (at < 0 || (at > 0 && !content.slice(0, at).endsWith('\n\n'))) return
  const line = content.slice(at + prefix.length)
  const match = /^(\d+)(K?) of \d+K? used\. [^\n]+/.exec(line)
  if (!match || !match[0].endsWith(SAVE_ACTION) || !line.slice(match[0].length).startsWith(`\n</${MOD}>`)) return
  const used = Number(match[1]) * (match[2] ? 1000 : 1)
  return Number.isSafeInteger(used) ? used : undefined
}

function saveReminder(tokens: number, limit: number, growth: Record<string, number>, { threshold }: Reading): string {
  const basis =
    threshold === null
      ? 'Automatic history replacement is off.'
      : threshold === undefined
        ? 'The automatic threshold is unknown. The host may replace history earlier.'
        : 'The host may replace the history soon.'
  return `Shift hint: ${formatK(tokens)} of ${formatK(limit)} used. ${basis}${sources(growth)} ${SAVE_ACTION}`
}

// Token counts per row are not known, so the growth is counted in characters and named by shares.
export function addGrowth(gauge: Gauge, source: string, chars: number): Gauge {
  if (chars <= 0) return gauge
  return { ...gauge, growth: { ...gauge.growth, [source]: (gauge.growth[source] ?? 0) + chars } }
}

// The sources of at least 5% of the growth, largest first, three at most.
export function growthShares(growth: Record<string, number>): { source: string; share: number }[] {
  const total = Object.values(growth).reduce((sum, chars) => sum + chars, 0)
  if (total === 0) return []
  return Object.entries(growth)
    .map(([source, chars]) => ({ source, share: Math.round((chars / total) * 100) }))
    .filter(each => each.share >= 5)
    .sort((a, b) => b.share - a.share)
    .slice(0, 3)
}

function sources(growth: Record<string, number>): string {
  const shares = growthShares(growth)
  return shares.length === 0 ? '' : ` Mostly from: ${shares.map(each => `${each.source} ${each.share}%`).join(', ')}.`
}

// Characters of a row's content, whatever its blocks: text, tool calls and their results, thinking; an image counts as a fixed size.
export function contentChars(content: unknown): number {
  if (typeof content === 'string') return content.length
  if (Array.isArray(content)) return content.reduce((sum: number, block) => sum + contentChars(block), 0)
  if (typeof content !== 'object' || content === null) return 0
  const block = content as Record<string, unknown>
  if (block.type === 'image') return IMAGE_CHARS
  if (typeof block.text === 'string') return block.text.length
  if (typeof block.thinking === 'string') return block.thinking.length
  if (block.type === 'tool_use') return JSON.stringify(block.input ?? {}).length
  if (block.type === 'toolCall') return JSON.stringify(block.arguments ?? {}).length
  if (block.type === 'tool_result') return contentChars(block.content)
  return 0
}

const IMAGE_CHARS = 6000

// The growth of a history already there, counted the way rows are counted as they come: a tool result by the tool's name.
export function growthOf(messages: readonly { role: string; content: unknown }[]): Record<string, number> {
  const tools = new Map<string, string>()
  let gauge: Gauge = FRESH_GAUGE
  for (const message of messages) {
    const blocks = Array.isArray(message.content)
      ? (message.content as Record<string, unknown>[])
      : [{ type: 'text', text: message.content }]
    if (message.role === 'assistant') {
      for (const block of blocks) if (block.type === 'tool_use') tools.set(String(block.id), String(block.name))
      gauge = addGrowth(gauge, SOURCES.responses, contentChars(blocks))
      continue
    }
    for (const block of blocks) {
      const source =
        block.type === 'tool_result'
          ? (tools.get(String(block.tool_use_id)) ?? SOURCES.tools)
          : typeof block.text === 'string' && block.text.trimStart().startsWith('<system-reminder>')
            ? SOURCES.attachments
            : SOURCES.owner
      gauge = addGrowth(gauge, source, contentChars(block))
    }
  }

  return gauge.growth
}

// What the status tool answers: the fill, the limit, the growth since the last shift, when the next hints come, and what grew.
export function renderStatus(current: Gauge, reading: Reading): string {
  const { tokens, window, threshold } = reading
  if (tokens === undefined) return 'No reading yet: the first response since the last let-go has not come back.'
  const limit = threshold ?? window
  if (!(limit > 0)) return 'No context window reported yet.'
  const gauge = rebased(current, tokens, reading)
  const target = reminderAt(gauge, reading)
  const lines = [`Used: ${formatK(tokens)} of ${formatK(window)} window; ${automatic(threshold)}.`]
  if (gauge.base !== null) lines.push(`Since the last shift: +${formatK(Math.max(0, tokens - gauge.base))}.`)
  if (reminderLimit(reading) < limit) lines.push(`Estimated input budget for reminders: ${formatK(reminderLimit(reading))}.`)
  if (gauge.hinted !== null) lines.push(`Save reminder already given at ${formatK(gauge.hinted)}.`)
  else if (tokens >= target) lines.push(`Save reminder due at ${formatK(target)}. Update the board and working letter.`)
  else lines.push(`Save reminder at ${formatK(target)}.`)
  const shares = growthShares(gauge.growth)
  if (shares.length > 0) lines.push(`Grown mostly from: ${shares.map(each => `${each.source} ${each.share}%`).join(', ')}.`)

  return lines.join('\n')
}

// The gauge as an adapter keeps it, and what only the harness knows; how it is kept is the core's. A fresh process
// (a restart, a reload, a resumed session) starts with none of the stretch counted and restores it once.
export type GaugeKeeper = {
  // The current history's gauge, if a reading has been recorded.
  read(): Promise<Gauge | null>
  // A change applied to the gauge as it is then: a harness that serializes state changes applies it atomically.
  update(change: (current: Gauge) => Gauge): Promise<void>
  // Only the active stretch. A retained save reminder is evidence of delivery across a restart.
  history(): Promise<{ growth?: Record<string, number>; hinted?: number }>
  // The fill the stretch started from, if the last shift was this session's.
  base(): Promise<number | null>
  // How full the history is.
  reading(): Promise<Reading>
}

// A host checkpoint retains the snapshot identity until a prompt carries it.
export function pendingNative(gauge: Gauge) {
  return gauge.unassisted || gauge.offeredRecovery !== undefined ? gauge.native : undefined
}

export function restoredNative(keeper: GaugeKeeper, id?: string) {
  return keeper.update(current => {
    if (!id || current.native?.id !== id) return current
    const { offeredRecovery: _offer, native: _snapshot, nativeCue: _cue, ...rest } = current
    return { ...rest, unassisted: false }
  })
}

export function letGoGauge(unassisted: boolean, native?: NativeSnapshot): Gauge {
  return { ...FRESH_GAUGE, unassisted, whole: true, ...(native && { native }) }
}

// A hint for the agent if the fill since the last shift calls for one, given in the same change that finds it: tools
// ending together never both carry it.
export async function takeHint(keeper: GaugeKeeper): Promise<string | null> {
  await restore(keeper)
  const reading = await keeper.reading()
  let text: string | null = null
  await keeper.update(current => {
    // A tool result can be dropped even after this hook returns. Leave the
    // private snapshot for a prompt with admission evidence.
    if (current.unassisted && current.native) {
      if (!current.nativeCue) {
        text = NATIVE_CUE
        return { ...start(current, reading), nativeCue: true }
      }
      const hint = shiftHint({ ...current, unassisted: false }, reading)
      text = hint.text
      return { ...hint.gauge, unassisted: true }
    }
    const hint = shiftHint(complete(current), reading)
    text = hint.text

    return hint.gauge
  })

  return text
}

// A hint offered with the next prompt, which may not go: the gauge keeps everything else at once and marks the hint
// given only at `take`, so a hint whose prompt failed comes again with the next one. One prompt at a time asks.
export async function offerHint(keeper: GaugeKeeper) {
  await restore(keeper)
  const reading = await keeper.reading()
  const id = Math.random()
  const offered: { gauge?: Gauge; text?: string } = {}
  await keeper.update(current => {
    // A harness may run the change again on a newer gauge: only the last run's hint is offered.
    delete offered.gauge
    delete offered.text
    // The next prompt retries an unconfirmed offer. Tools can set the first baseline meanwhile.
    const { offeredHint: _hint, offeredProgress: _prior, offeredRecovery, ...now } = complete(current)
    if (offeredRecovery !== undefined) now.unassisted = true
    const hint = shiftHint(now, reading)
    if (hint.text === null) return hint.gauge
    offered.gauge = hint.gauge
    offered.text = hint.text

    if (hint.text === UNASSISTED_HINT) {
      // A later automatic reset can have the same null base. Only this offer's receipt can clear it.
      offered.gauge = { ...hint.gauge, offeredRecovery: id }
      return offered.gauge
    }
    // A pending estimate must not block a save reminder on a tool result.
    const reminder = !hint.text.startsWith(PROGRESS_PREFIX)
    return { ...now, offeredHint: { id, reminder }, offeredProgress: hint.gauge.progressAt }
  })
  const { gauge: given, text } = offered
  if (given === undefined || text === undefined) return null

  return {
    text,
    recovery: given.offeredRecovery,
    // A confirmed cancellation releases this prompt's reservation for the next tool.
    cancel: () =>
      keeper.update(current => {
        if (current.offeredRecovery === id) {
          const { offeredRecovery: _receipt, ...rest } = current
          return { ...rest, unassisted: true }
        }
        if (current.offeredHint?.id !== id) return current
        const { offeredHint: _hint, offeredProgress: _progress, ...rest } = current
        return rest
      }),
    // Never over a newer count: a tool's hint given meanwhile, or a stretch begun since, stands.
    take: () =>
      keeper.update(current => {
        if (given.offeredRecovery !== undefined) {
          if (current.offeredRecovery !== given.offeredRecovery) return current
          const { offeredRecovery: _receipt, ...rest } = current
          return rest
        }
        if (current.offeredHint?.id !== id) return current
        const { offeredHint, offeredProgress: _offered, ...rest } = current
        return {
          ...rest,
          ...(offeredHint.reminder && current.hinted === null ? { hinted: given.hinted } : {}),
          ...(given.progressAt !== undefined && given.progressAt > (current.progressAt ?? 0) ? { progressAt: given.progressAt } : {}),
        }
      }),
  }
}

// What a row added to the stretch's history, by where it came from.
export async function countGrowth(keeper: GaugeKeeper, source: string, chars: number): Promise<void> {
  await restore(keeper)
  await keeper.update(current => addGrowth(complete(current), source, chars))
}

// What shift_status answers.
export async function gaugeStatus(keeper: GaugeKeeper): Promise<string> {
  await restore(keeper)
  const reading = await keeper.reading()

  const current = complete(await keeper.read())
  return renderStatus(current, reading)
}

function complete(current: Gauge | null): Gauge {
  return normalizeGauge({ ...FRESH_GAUGE, ...current })
}

// Restore once, after usage becomes available. Crossing today's target says
// nothing about delivery under an earlier client's settings or reminder rule.
async function restore(keeper: GaugeKeeper): Promise<void> {
  if (complete(await keeper.read()).whole) return
  const reading = await keeper.reading()
  if (reading.tokens === undefined || !((reading.threshold ?? reading.window) > 0)) return
  const base = await keeper.base()
  const { growth = {}, hinted: retained } = await keeper.history()
  const tokens = reading.tokens
  await keeper.update(current => {
    const now = complete(current)
    if (now.whole) return now
    const merged = Object.entries(now.growth).reduce((sum, [source, chars]) => addGrowth(sum, source, chars), { ...now, growth })
    // A retained message displays a rounded token count. Do not mistake
    // rounding up to the next thousand for a later history reset.
    const rounded = retained !== undefined && retained > tokens && formatK(retained) === formatK(tokens)
    const hinted = now.hinted ?? (rounded ? tokens : (retained ?? null))
    const restored = rebased({ ...merged, base: now.base ?? base, hinted, whole: true }, tokens, reading)
    return reading.progress ? contextProgress(restored, reading).gauge : restored
  })
}
