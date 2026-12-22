import type { SupportLevel } from '../types'

const lookup = 'Before investigating, check what the project already knows and whether it applies here.'
const author = `- Use Shift as part of the task. As soon as you verify a reusable finding, update the relevant document or Shift note. State where it applies and how to check it. Skip duplicates. The next person may have the project but none of this conversation.
- If the right place was hard to find, leave a route to it. Recheck affected guidance when its sources change.`
const report = 'Tell the main agent what you found, where it applies, how to check it and what needs updating.'

function rules(body: string) {
  return `## Working with Shift\n\n${body}`
}
const main = `- ${lookup}\n${author}\n- `

export const builtInRules = {
  main: {
    1: rules(main + 'Keep the board and your letter current before the host replaces history. Recheck pending findings after a reset.'),
    2: rules(main + 'Before a shift, review pending checks. Leave the next step and open questions for when the user returns.'),
    3: rules(
      main +
        'Before a shift, review pending checks. Before resuming work, verify the next step against the latest request and actual results.',
    ),
  },
  worker: {
    read: rules(`- ${lookup}\n- ${report}`),
    edit: rules(`- ${lookup}\n${author}\n- Update only shared material you can edit. Report changes and open checks to the main agent.`),
    context: rules(`- Check the supplied project context for relevant findings. Flag anything you cannot verify.\n- ${report}`),
  },
} as const

export function userRules(profile: SupportLevel | keyof typeof builtInRules.worker) {
  return typeof profile === 'number' ? builtInRules.main[profile] : builtInRules.worker[profile]
}

// The generated section belongs to the delivered copy, never to the editable revision.
export const USER_DIVIDER = '\n\n---\n\n'

export function userBlock(rules: string, decisions: string | null) {
  return decisions ? rules + USER_DIVIDER + decisions : rules
}
