import { BOARD } from '../layout'
import { formatK } from '../markdown'
import type { Settings } from '../project/settings'
import { checklist } from '../texts/prompts'
import type { Gauge, HintTargets, Reading } from '../types'

// A stretch needs enough new work to justify the cost of a voluntary shift.
function nextSoft(base: number, tokens: number, limit: number, targets: HintTargets): number | null {
  if (targets.soft === null) return null
  const at = Math.max(tokens, targets.soft, base + 200_000)
  return at + Math.round(limit * 0.1) <= targets.final ? at : null
}

export function finalAt(limit: number): number {
  return Math.round(limit * 0.84)
}

function hintTargets(limit: number, overrides?: HintTargets, softHints = true): HintTargets {
  const targets = overrides ?? { soft: Math.round(limit * 0.6), final: finalAt(limit) }
  return softHints ? targets : { ...targets, soft: null }
}

// Give a new stretch some room even when the previous shift left a full history.
function firstFinal(base: number, limit: number, final: number): number {
  if (base < final) return final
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
function rebased(gauge: Gauge, tokens: number): Gauge {
  if (gauge.base === null || tokens >= (gauge.hinted ?? gauge.base)) return gauge
  const { milestone: _given, progressAt: _previous, offeredProgress: _offer, offeredHint: _hint, ...rest } = gauge
  return { ...rest, base: tokens, hinted: null, growth: {} }
}

export function hintOptions({ soft, progress }: Settings['hints']) {
  return { softHints: soft, progress }
}

// Interpret a legacy reading once, before another change of model or settings.
export function identifyHint(gauge: Gauge, final: number): Gauge {
  if (gauge.hinted === null || gauge.milestone) return gauge
  return { ...gauge, milestone: gauge.hinted >= final ? 'final' : 'soft' }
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

// Keep progress separate from shift milestones. A late sample consumes all the steps it crossed.
export function contextProgress(gauge: Gauge, reading: Reading) {
  const { tokens, window, threshold, hintTargets: overrides } = reading
  const limit = threshold ?? window
  const base = gauge.base
  if (!(limit > 0) || base === null || tokens === undefined || tokens < base + PROGRESS_STEP) return { gauge, text: null }
  const progressAt = base + Math.floor((tokens - base) / PROGRESS_STEP) * PROGRESS_STEP
  if (progressAt <= Math.max(gauge.progressAt ?? 0, gauge.offeredProgress ?? 0)) return { gauge, text: null }
  // A reminder consumes this crossing even if the window later changes.
  const next = { ...identifyHint(gauge, overrides?.final ?? finalAt(limit)), progressAt }
  if (progressAt <= (gauge.hinted ?? 0) || next.milestone === 'final' || !(limit > tokens)) return { gauge: next, text: null }
  const until =
    threshold === null
      ? 'in the reported window (automatic history replacement is off)'
      : threshold === undefined
        ? 'in the reported window (automatic threshold unknown)'
        : 'until the automatic threshold'
  const text = `${PROGRESS_PREFIX}~${formatK(limit - tokens)} tokens left ${until}. Update Next if plans change.`
  return { gauge: next, text }
}

// A reading that crosses both milestones gives only the final hint.
export function shiftHint(current: Gauge, reading: Reading): { gauge: Gauge; text: string | null } {
  const { tokens, window, threshold, hintTargets: overrides, softHints } = reading
  // A confirmed automatic replacement can precede the first usage reading of the new history.
  if (current.unassisted) return { gauge: { ...current, base: current.base ?? tokens ?? null, unassisted: false }, text: UNASSISTED_HINT }
  if (tokens === undefined) return { gauge: current, text: null }
  const limit = threshold ?? window
  if (!(limit > 0)) return { gauge: current, text: null }
  const targets = hintTargets(limit, overrides, softHints)
  const gauge = identifyHint(rebased(current, tokens), targets.final)
  if (gauge.base === null) return { gauge: { ...gauge, base: tokens }, text: null }
  if (gauge.offeredHint?.milestone === 'final') return { gauge, text: null }
  const reminder = (milestone: 'soft' | 'final', text: string) => {
    const hinted = { ...gauge, hinted: tokens, milestone }
    return { gauge: reading.progress ? contextProgress(hinted, reading).gauge : hinted, text }
  }
  if (tokens >= firstFinal(gauge.base, limit, targets.final) && gauge.milestone !== 'final')
    return reminder('final', finalHint(tokens, limit, gauge.growth, reading))

  if (gauge.hinted === null && !gauge.offeredHint?.milestone && nextSoft(gauge.base, tokens, limit, targets) === tokens)
    return reminder(
      'soft',
      reading.level === 1
        ? 'Shift hint: Review the board and working letter at the next stage boundary. Keep working.'
        : softHint(tokens - gauge.base, gauge.growth),
    )

  return reading.progress ? contextProgress(gauge, reading) : { gauge, text: null }
}

function softHint(grown: number, growth: Record<string, number>): string {
  return `Shift hint: the history has grown by ${formatK(grown)} since the last shift.${sources(growth)} This is not an alarm — running out of room gets a hint of its own. If you are at a stage boundary and the stretch's history is not needed whole any more, shift; otherwise keep working.`
}

function finalHint(tokens: number, limit: number, growth: Record<string, number>, { level, threshold }: Reading): string {
  const basis =
    threshold == null
      ? `This reminder uses the reported window because ${automatic(threshold)}.`
      : 'The harness may soon let go of the history without your letter.'
  const action =
    level === 1
      ? 'Update the board and working letter now, then keep working. The host controls history replacement.'
      : `Shift now. ${checklist(level)}`
  const fill = level === 1 ? 'History is nearly full.' : `${formatK(tokens)} of ${formatK(limit)} used.`
  return `Shift hint: ${fill} ${basis}${sources(growth)} ${action}`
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
export function renderStatus(current: Gauge, { level, tokens, window, threshold, hintTargets: overrides, softHints }: Reading): string {
  if (tokens === undefined) return 'No reading yet: the first response since the last let-go has not come back.'
  const limit = threshold ?? window
  if (!(limit > 0)) return 'No context window reported yet.'
  const targets = hintTargets(limit, overrides, softHints)
  const gauge = identifyHint(rebased(current, tokens), targets.final)
  const base = gauge.base ?? tokens
  const final = firstFinal(base, limit, targets.final)
  const lines = [`Used: ${formatK(tokens)} of ${formatK(window)} window; ${automatic(threshold)}.`]
  if (gauge.base !== null) lines.push(`Since the last shift: +${formatK(Math.max(0, tokens - gauge.base))}.`)
  if (gauge.milestone === 'final' && tokens < final) lines.push(`Final reminder already given at ${formatK(gauge.hinted ?? tokens)}.`)
  else if (tokens >= final)
    lines.push(`Past the final hint at ${formatK(final)}: ${level === 1 ? 'update the working letter' : 'shift now'}.`)
  else {
    const soft = gauge.hinted === null ? nextSoft(base, tokens, limit, targets) : null
    const next = soft === null ? 'no soft hint before the final' : `next soft hint at ${formatK(soft)}`
    lines.push(`Hints: ${next}; final at ${formatK(final)}.`)
  }
  const shares = growthShares(gauge.growth)
  if (shares.length > 0) lines.push(`Grown mostly from: ${shares.map(each => `${each.source} ${each.share}%`).join(', ')}.`)

  return lines.join('\n')
}

export const UNASSISTED_HINT = `The harness let the history go by itself, without your shift. Before going on, read the board \`${BOARD}\`. If resuming a case, read its current card with sft case show ID --json.`

// The gauge as an adapter keeps it, and what only the harness knows; how it is kept is the core's. A fresh process
// (a restart, a reload, a resumed session) starts with none of the stretch counted and restores it once.
export type GaugeKeeper = {
  // The gauge as kept; null or a gauge of an older version of the mod is completed with the fields added since.
  read(): Promise<Gauge | null>
  // A change applied to the gauge as it is then: a harness that serializes state changes applies it atomically.
  update(change: (current: Gauge) => Gauge): Promise<void>
  // The growth of the history as it is now, per source: what a fresh process counts from.
  history(): Promise<Record<string, number>>
  // The fill the stretch started from, if the last shift was this session's.
  base(): Promise<number | null>
  // How full the history is.
  reading(): Promise<Reading>
}

// A gauge after any let-go of the main history: a new stretch, whole from its start; one the agent did not ask for
// is told to it at its next look.
export function letGoGauge(unassisted: boolean): Gauge {
  return { ...FRESH_GAUGE, unassisted, whole: true }
}

// A hint for the agent if the fill since the last shift calls for one, given in the same change that finds it: tools
// ending together never both carry it.
export async function takeHint(keeper: GaugeKeeper): Promise<string | null> {
  await restore(keeper)
  const reading = await keeper.reading()
  let text: string | null = null
  await keeper.update(current => {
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
    const pending = identifyHint(now, reading.hintTargets?.final ?? finalAt(reading.threshold ?? reading.window))
    // A tool may still deliver a final while a soft reminder is waiting for its prompt.
    const milestone = hint.text.startsWith(PROGRESS_PREFIX) ? undefined : hint.gauge.milestone
    return { ...pending, offeredHint: { id, milestone }, offeredProgress: hint.gauge.progressAt }
  })
  const { gauge: given, text } = offered
  if (given === undefined || text === undefined) return null

  return {
    text,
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
          ...(offeredHint.milestone && current.milestone !== 'final' ? { hinted: given.hinted, milestone: offeredHint.milestone } : {}),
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
  if (current.hinted !== null && !current.milestone && reading.window > 0)
    await keeper.update(now => identifyHint(now, reading.hintTargets?.final ?? finalAt(reading.threshold ?? reading.window)))
  return renderStatus(current, reading)
}

function complete(current: Gauge | null): Gauge {
  return { ...FRESH_GAUGE, ...current }
}

// The base from the last shift of this session, the growth from the history plus whatever this process counted before
// the restore finished, and the last hint as given before. Once; a let-go marks the count whole itself.
// Not before the first reading: the last hint is placed by the fill, and one placed at none would come again.
async function restore(keeper: GaugeKeeper): Promise<void> {
  if (complete(await keeper.read()).whole) return
  const reading = await keeper.reading()
  if (reading.tokens === undefined || !((reading.threshold ?? reading.window) > 0)) return
  const base = await keeper.base()
  const growth = await keeper.history()
  await keeper.update(current => {
    const now = complete(current)
    if (now.whole) return now
    const merged = Object.entries(now.growth).reduce((sum, [source, chars]) => addGrowth(sum, source, chars), { ...now, growth })
    const from = now.base ?? base

    const restored = identifyHint(
      { ...merged, base: from, hinted: now.hinted ?? lastStep(from, reading), whole: true },
      reading.hintTargets?.final ?? finalAt(reading.threshold ?? reading.window),
    )
    return reading.progress ? contextProgress(restored, reading).gauge : restored
  })
}

// On restore, infer the milestones already passed in this stretch.
export function lastStep(base: number | null, { tokens, window, threshold, hintTargets: overrides, softHints }: Reading): number | null {
  if (base === null || tokens === undefined || tokens < base) return null
  const limit = threshold ?? window
  const targets = hintTargets(limit, overrides, softHints)
  if (tokens >= firstFinal(base, limit, targets.final)) return tokens
  const soft = nextSoft(base, base, limit, targets)
  return soft !== null && tokens >= soft ? soft : null
}
