import type { EngineInterface, PromptSubmitArgs } from 'claude-code'
import { atom, read, update } from 'claude-code'
import { afterTurn, type DeliverInput, FRESH_LOOP, type Loop, type Project, type ShiftStart, startSession } from '../../../core/src/index'
import { loadFiles, sessionKey } from './context'
import { projectOf } from './disk'

// The engine lists a module's state from atoms declared in the same file, so each file declares the ones it touches.
const starting = atom({ plugin: 'shift', key: 'starting' } as const, null as { session: string; start: ShiftStart } | null)

export async function rememberStart($: EngineInterface, start?: ShiftStart) {
  if (!start) return
  const session = await sessionKey($)
  await update($, starting, () => ({ session, start }))
}

export async function takeStart($: EngineInterface) {
  const pending = await read($, starting)
  if (!pending) return
  await update($, starting, () => null)
  if (pending.session === (await sessionKey($))) return pending.start
}

const loop = atom({ plugin: 'shift', key: 'loop' } as const, FRESH_LOOP)
// The shift loop's state in the plugin's atoms; rows in the transcript.
export function loopOf($: EngineInterface): Loop {
  return {
    read: () => read($, loop),
    // One update of one atom: a change that claims the shift, or marks the owner heard, is never split.
    update: async change => {
      await update($, loop, change)
    },
    tell: row => $.ui.log(row),
  }
}

export function resumeWith($: EngineInterface): DeliverInput {
  return async (prompt, attachments) => {
    // What the owner's held messages carried goes as they gave it.
    const carried = attachments as PromptSubmitArgs['attachments']
    const submitted = await $.prompt.submit(carried === undefined ? { text: prompt } : { text: prompt, attachments: carried })
    if ('drop' in submitted) throw new Error(`the message was dropped: ${submitted.drop}`)
    return { acceptedText: submitted.text }
  }
}

// After the turn: the pending shift lets the history go, and the session's files come back as the shift left them.
export async function handOver($: EngineInterface, expected: string): Promise<void> {
  const project = await projectOf($)
  await afterTurn(
    project,
    loopOf($),
    {
      fill: async () => (await $.session.usage()).context.tokens,
      letGo: async instructions => {
        let done
        try {
          done = await $.session.compact({ instructions })
        } catch (error) {
          if (directRefusal(error)) return { outcome: 'refused', reason: 'the host cannot let go in a headless session' }
          throw error
        }
        if (done.messages === undefined) return { outcome: 'refused', reason: done.skip ?? 'the harness did not let the history go' }

        // Let go already: a reading that fails after it must not make the shift look not made.
        const after = await $.session.usage().then(
          usage => usage.context.tokens,
          () => undefined,
        )

        return { outcome: 'replaced', before: done.tokensBefore, after: after ?? done.tokensAfter }
      },
      starting: start => rememberStart($, start),
      deliverInput: resumeWith($),
      // The session's files and the doctrine as the shift left them: the settings may have moved a record.
      afterLetGo: async () => refresh($, project),
    },
    false,
    expected,
  )
}

export function directRefusal(error: unknown): boolean {
  return String(error).includes('$.session.compact: not available in a headless')
}

async function refresh($: EngineInterface, project: Project): Promise<void> {
  // The tocs are not refreshed here: a document a script changed gets its toc with the next prompt's note.
  const start = await startSession(project, true, false)
  await loadFiles($, project, start.doctrine, false)
}
