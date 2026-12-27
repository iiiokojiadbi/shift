// Only named record tools shorten revisions. The archive, snapshots and draft
// filenames always use the full counter, including its leading zeroes.
const full = /^r-[0-9a-f]{16}$/
const short = /^r-(?:0|[1-9a-f][0-9a-f]{0,14})$/

export function agentRevision(revision: string): string {
  return full.test(revision) ? revision.replace(/^r-0+(?=[0-9a-f])/, 'r-') : revision
}

export function storedRevision(revision: string): string | undefined {
  if (revision === 'new') return ''
  if (full.test(revision)) return revision
  // A partially padded counter can be a copying mistake. Never trim the input.
  if (short.test(revision)) return 'r-' + revision.slice(2).padStart(16, '0')
}

export function draftRevisions(drafts: Record<string, string>) {
  // Keep recovery files under their original names. A stray file named with
  // a short key must not take the place of an editable draft.
  return Object.fromEntries(
    Object.entries(drafts)
      .filter(([base]) => !short.test(base))
      .map(([base, path]) => [agentRevision(base), path]),
  )
}
