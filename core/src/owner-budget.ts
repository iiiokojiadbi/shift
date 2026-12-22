import type { Project } from './project'
import { ownerForSession } from './records'
import { archiveCall } from './saved'
import { fileBlock } from './texts/prompts'
import { builtInRules, userBlock } from './texts/user'

export const OWNER_REVIEW = 3000
export const OWNER_HIGH = 5000
export type OwnerTotals = { main: number; worker: number }
export type OwnerBudget = OwnerTotals & { estimated: boolean; groups: OwnerTotals[] }

export function budgetLevel(tokens: number) {
  return tokens >= OWNER_HIGH ? 2 : tokens >= OWNER_REVIEW ? 1 : 0
}

export async function textCounts(project: Project, texts: string[]) {
  if (project.store.archive) {
    const result = await archiveCall<number[]>(project, { action: 'count-tokens', texts }).catch(() => null)
    if (Array.isArray(result) && result.length === texts.length && result.every(n => Number.isSafeInteger(n) && n >= 0))
      return { counts: result, estimated: false }
  }
  return { counts: texts.map(text => Math.ceil(text.length / 4)), estimated: true }
}

// Keep the unnamed slot and repeated titles distinct. Only the full role block
// determines the budget. Encoding adjacent groups separately can change token boundaries.
export function ownerGroups(text: string) {
  const groups = ['']
  for (const line of text.split('\n')) {
    if (line.trim().startsWith('## ')) groups.push('')
    groups[groups.length - 1] += `${line}\n`
  }
  return groups.map((raw, index) => {
    const lines = raw.trim().split('\n')
    const heading = index ? lines.shift()?.trim().slice(3) : undefined
    if (index === 0 && lines[0]?.startsWith('# ')) lines.shift()
    const body = lines.join('\n').trim()
    return { heading, text: /^\s*- /m.test(body) ? (heading ? raw.trim() : body) : '' }
  })
}

export async function ownerBudget(project: Project, text: string, details = false): Promise<OwnerBudget> {
  const path = project.settings.files.owner
  const roles = ['main', 'worker'] as const
  const delivered = roles.map(role => ownerForSession(text, role))
  const texts = delivered.map((body, i) =>
    fileBlock(path, userBlock(i === 0 ? builtInRules.main[3] : builtInRules.worker.read, body), 'decisions'),
  )
  const groups = details ? ownerGroups(text) : []
  for (const group of groups) {
    // Omitting even one rule normalizes spacing across the entire delivered file.
    roles.forEach((role, i) => {
      const part = ownerForSession(group.text, role, delivered[i] !== text)
      texts.push(part === 'none' ? '' : part.trim())
    })
  }
  const { counts, estimated } = await textCounts(project, texts)
  const totals = (slot: number) => ({ main: counts[slot * 2] ?? 0, worker: counts[slot * 2 + 1] ?? 0 })
  return { ...totals(0), estimated, groups: groups.map((_, i) => totals(i + 1)) }
}

export function budgetNotice(before: OwnerTotals | undefined, after: OwnerTotals) {
  if (!before || (budgetLevel(after.main) <= budgetLevel(before.main) && budgetLevel(after.worker) <= budgetLevel(before.worker))) return ''
  return `Decisions · main ${after.main} · worker ${after.worker} tokens. Review duplicates and expired rules. Keep independent rules separate.`
}
// Observation checkpoints need only the two totals. Even at one token per
// UTF-8 byte, small records cannot cross the first threshold.
export async function ownerSnapshot(project: Project, text: string): Promise<OwnerTotals | undefined> {
  const overhead = Math.max(builtInRules.main[3].length, builtInRules.worker.read.length) + 40
  if ((text.length + project.settings.files.owner.length) * 3 + overhead < OWNER_REVIEW) return { main: 0, worker: 0 }
  const { main, worker, estimated } = await ownerBudget(project, text)
  return estimated ? undefined : { main, worker }
}
