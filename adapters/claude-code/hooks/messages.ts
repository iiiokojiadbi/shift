import { type EngineInterface } from 'claude-code'
import { holdOwner, shiftCommandProblem, shiftNow, SOURCES } from '../../../core/src/index'
import { loopOf, rememberStart } from './handover'

// Who a row came from, as the hint names it; rows outside the model's history are not counted.
export function growthSource(door: string, origin: { kind: string; tool?: string } | undefined): string | null {
  if (door === 'tool-result') return origin?.kind === 'tool' && origin.tool !== undefined ? origin.tool : SOURCES.tools
  if (door === 'response') return SOURCES.responses
  if (door === 'prompt' || door === 'command') return SOURCES.owner
  if (door === 'compaction' || door === 'notice' || door === 'queue') return null

  return SOURCES.attachments
}

// The tools that run a subagent: what it writes comes back as this call's own.
export const SPAWNS: ReadonlySet<string> = new Set(['Agent', 'Task'])

// An Edit or Write the engine held for the machine's owner to review instead of writing: the file is unchanged, so
// nothing followed it and no document mentions what it would have made.
export function heldForReview(done: { result?: unknown }): boolean {
  const result = done.result as { staged?: boolean } | undefined

  return result?.staged === true
}

// A context entry past 100,000 characters reaches the model as a head and a path: a long note goes as several entries,
// cut between lines, in order, so the letter at its end is read whole.
const PIECE = 90_000

export function pieces(text: string): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > PIECE) {
    const cut = rest.lastIndexOf('\n', PIECE)
    const at = cut <= 0 ? PIECE : cut
    out.push(rest.slice(0, at))
    rest = rest.slice(at).replace(/^\n/, '')
  }

  return [...out, rest]
}

// Store an abort before either the delayed end or an idle recovery loads the project.
export async function endingShift($: EngineInterface, aborted: boolean) {
  const loop = loopOf($)
  if (!aborted) return (await loop.read()).pending?.dir
  let dir: string | undefined
  await loop.update(current => {
    dir = current.pending?.dir
    return current.pending ? { ...current, pending: { ...current.pending, aborted: true } } : current
  })
  return dir
}

// The mod does not receive its own prompt hook. Treat /unshift arguments
// already accepted by the command as owner input if a shift has since begun.
export async function submitWords($: EngineInterface, text: string) {
  if (!(await holdOwner(loopOf($), { text }))) await $.prompt.submit({ text, asUser: true })
}

// The owner's /shift, a letter still waiting with it; the letter is told once the message went.
export async function submitShift($: EngineInterface, now: Awaited<ReturnType<typeof shiftNow>>): Promise<void> {
  const problem = shiftCommandProblem(await loopOf($).read())
  if (problem) {
    $.ui.log(problem)
    return
  }
  const submitted = await $.prompt.submit({
    text: now.text,
    ...(now.attachments ? { attachments: now.attachments as NonNullable<Parameters<typeof $.prompt.submit>[0]['attachments']> } : {}),
  })
  if (!('drop' in submitted)) {
    await rememberStart($, now.start).catch(() => {})
    await now.delivered()
  }
}
