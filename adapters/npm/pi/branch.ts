import { createHash } from 'node:crypto'
import {
  type CompactionEntry,
  estimateTokens,
  type ExtensionContext,
  findCutPoint,
  type SessionEntry,
} from '@earendil-works/pi-coding-agent'
import {
  attachSkills,
  formatK,
  type LoopState,
  MOD,
  type Project,
  type ShiftRole,
  type SkillFile,
  type Suggestions,
} from '../../../core/src/index'
import { projectAt } from '../../../storage/node'

// The custom entry that keeps a wait note across a reload: the extension's own state lives only as long as its runtime.
export const DELIVERY_ENTRY = `${MOD}:delivery`

export const LETTER_BRANCH = `${MOD}:letter-branch`

export const OFFER_ENTRY = `${MOD}:offered`

export type LetterOffer = {
  id: string
  hash: string
  cached?: string
  localOnly?: boolean
  start?: { initial: string; length: number; hash: string }
}

export const hashText = (text: string) => createHash('sha256').update(text).digest('hex')

export const WAIT_ENTRY = `${MOD}:wait`

// The wait note of the branch the session stands on: its last wait entry, written whenever the note changes. A note
// cleared by a message rewound off this branch still waits on it: every clearing is followed by the message that
// carries the letter — the mod's, or the owner's /shift. The system prompt pi records as a message carries none.
type BranchWait = Pick<LoopState, 'note' | 'received'>

export function branchWait(ctx: ExtensionContext): BranchWait {
  let followed = false
  for (const entry of ctx.sessionManager.getBranch().toReversed()) {
    if (entry.type === 'custom' && entry.customType === OFFER_ENTRY && entry.data === null) followed = true
    if ((entry.type === 'custom_message' && entry.customType === MOD) || (entry.type === 'message' && entry.message.role !== 'system'))
      followed = true
    if (entry.type === 'custom' && entry.customType === DELIVERY_ENTRY) break
    if (entry.type !== 'custom' || entry.customType !== WAIT_ENTRY) continue
    const wait = entry.data as BranchWait | undefined
    if (wait && (wait.note !== null || wait.received || followed)) return wait
  }

  return { note: null }
}

// What a let-go summarizes: the conversation, not the system prompt pi records as a message of its own.
function summarized(entry: SessionEntry): boolean {
  return entry.type === 'message' ? entry.message.role !== 'system' : entry.type === 'custom_message' || entry.type === 'branch_summary'
}

// pi lets go only of the messages before the cut it finds by keepRecentTokens, counted from the last let-go; with none
// there — a history no bigger, the cut on its first message — it refuses as "session too small". The same cut is
// found here, before the shift is accepted.
export function cannotLetGo(ctx: ExtensionContext, keep: number): string | null {
  const branch = ctx.sessionManager.getBranch()
  const last = branch.findLastIndex(entry => entry.type === 'compaction')
  const kept = last === -1 ? -1 : branch.findIndex(entry => entry.id === (branch[last] as CompactionEntry).firstKeptEntryId)
  const start = kept === -1 ? Math.max(0, last + 1) : kept
  const cut = findCutPoint(branch, start, branch.length, keep)
  if (branch.slice(start, cut.firstKeptEntryIndex).some(summarized)) return null
  const since = branch.slice(start).reduce((sum, entry) => sum + (entry.type === 'message' ? estimateTokens(entry.message) : 0), 0)

  return `the history since the last let-go is about ${formatK(since)} tokens, and pi keeps its last ${formatK(keep)} whole, so it has nothing to let go.`
}

// The project loaded once for the hook at hand.
export const promptSkills = new WeakMap<object, { root: string; session: string; files: SkillFile[] }>()
export async function branchProject(ctx: ExtensionContext, lifecycle?: 'start'): Promise<Project> {
  const actor = ctx.sessionManager.getSessionId()
  const entries = ctx.sessionManager.getBranch()
  const anchor = entries.findLast(entry => entry.type === 'custom' && entry.customType === DELIVERY_ENTRY)
  const branch = anchor?.type === 'custom' && typeof anchor.data === 'string' ? anchor.data : null
  const letter = entries.findLast(entry => entry.type === 'custom' && entry.customType === LETTER_BRANCH)
  const letterSession = letter?.type === 'custom' ? JSON.stringify([actor, letter.data]) : actor
  const project = await projectAt(ctx.cwd, actor, letterSession, lifecycle)
  const skills = promptSkills.get(ctx.sessionManager)
  if (skills?.session === actor && skills.root === ctx.cwd && project.settings.enabled) await attachSkills(project, skills.files)
  project.deliveryKey = JSON.stringify([actor, branch])
  return project
}

export function once(ctx: ExtensionContext): () => Promise<Project> {
  const loading = branchProject(ctx)
  return () => loading
}

export const SUGGESTION_ENTRY = `${MOD}:document-receipts`
export function receipts(ctx: ExtensionContext, data: unknown, role: ShiftRole) {
  const saved = data as { session: string; root: string; role: ShiftRole; suggested: Suggestions }
  if (saved.session === ctx.sessionManager.getSessionId() && saved.root === ctx.cwd && saved.role === role) return saved.suggested
}
