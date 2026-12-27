import type { EngineInterface } from 'claude-code'
import { atom, read, update } from 'claude-code'
import type { GaugeKeeper } from '../../../core/src/index'
import {
  contentChars,
  countGrowth as countChars,
  FRESH_GAUGE,
  gaugeStatus,
  growthOf,
  measuredThreshold,
  retainedReminder,
  shiftBase,
} from '../../../core/src/index'
import { projectOf } from './disk'

// The engine lists a module's state from atoms declared in the same file, so each file declares the ones it touches.
const gauge = atom({ plugin: 'shift', key: 'gauge' } as const, FRESH_GAUGE)
const limit = atom({ plugin: 'shift', key: 'limit' } as const, null)

export async function forgetLimit($: EngineInterface) {
  await update($, limit, old => ({ revision: (old?.revision ?? 0) + 1 }))
}

// A summary is local, but it walks the history. Reuse it between tools in the same turn.
async function measurement($: EngineInterface) {
  const stale = { tokens: undefined, window: 0, threshold: undefined }
  const model = await $.session.model()
  const { tokens, window } = (await $.session.usage()).context
  if (tokens === undefined) return { tokens, window, threshold: undefined }
  const known = await read($, limit)
  if (known?.sample?.window === window && known.sample.model === model) {
    if ((await $.session.model()) !== model) return stale
    // A second read can reuse this hook's snapshot. An update retries against a concurrent invalidation.
    const latest = await update($, limit, current => current)
    if (latest?.revision !== known.revision) return stale
    return { tokens, window, threshold: known.sample.threshold }
  }
  const revision = known?.revision ?? 0
  const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => undefined)
  const breakdown = usage?.context.breakdown
  if ((usage && usage.context.window !== window) || (breakdown && breakdown.model !== model) || (await $.session.model()) !== model)
    return stale
  const threshold =
    breakdown?.isAutoCompactEnabled === false
      ? null
      : breakdown?.isAutoCompactEnabled
        ? measuredThreshold(window, breakdown.autoCompactThreshold)
        : undefined
  const saved = await update($, limit, old =>
    (old?.revision ?? 0) === revision ? { revision, sample: { model, window, threshold } } : old,
  )
  return saved?.revision === revision ? { tokens, window, threshold } : stale
}

// What a row added to the stretch's history, by where it came from.
export async function countGrowth($: EngineInterface, source: string, content: unknown): Promise<void> {
  await countChars(keeperOf($), source, contentChars(content))
}

export async function statusText($: EngineInterface): Promise<string> {
  await forgetLimit($)
  return gaugeStatus(keeperOf($))
}

// The API history embeds hook context in a user text block or inside a
// tool result. A quoted instruction elsewhere in the chat is not a receipt.
function hookReminder(content: unknown, tool = false): number | undefined {
  if (Array.isArray(content)) {
    for (const part of content) {
      const used = part?.type === 'tool_result' ? hookReminder(part.content, true) : hookReminder(part?.text, tool)
      if (used !== undefined) return used
    }
    return
  }
  if (typeof content !== 'string') return
  // Prompt context occupies its own block. Tool context follows the result.
  const hook = tool ? 'tool.call' : 'prompt.submit'
  const prefix = `<system-reminder>\n${hook} hook additional context: `
  const at = content.lastIndexOf(prefix)
  if (at < 0 || (at > 0 && (!tool || !content.startsWith('\n\n', at - 2)))) return
  const closing = '\n</system-reminder>'
  const end = content.indexOf(closing, at)
  if (end < 0 || (!tool && content.slice(end + closing.length).trim())) return
  return retainedReminder(content.slice(at + prefix.length, end))
}

// The gauge in the plugin's state; the history and the base read from the session.
export function keeperOf($: EngineInterface): GaugeKeeper {
  return {
    read: () => read($, gauge),
    update: async change => {
      await update($, gauge, change)
    },
    history: async () => {
      const messages = await $.session.messages({ as: 'api' })
      let hinted: number | undefined
      for (const message of messages) {
        if (message.role === 'user') hinted = hookReminder(message.content) ?? hinted
      }
      return { growth: growthOf(messages), hinted }
    },
    base: async () => shiftBase(await projectOf($), await $.session.id()),
    reading: async () => ({
      progress: (await projectOf($)).settings.hints.progress,
      ...(await measurement($)),
    }),
  }
}
