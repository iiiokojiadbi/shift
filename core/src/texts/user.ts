const lookup = 'Check the map first. Verify that advice still applies.'
const author =
  'Use Shift as part of the task. Save reusable findings as you verify them. Improve existing notes first. Say when it applies and how to check it. Skip duplicates.'
const report = 'Tell the main agent what you found, where it applies, how to check it and what needs updating.'

function rules(body: string) {
  return `## Working with Shift\n\nSave yourself a second investigation. Your next session or another agent may have the project but none of this conversation.\n\n${body}`
}
const main = `${lookup} ${author}\n\n`

export const builtInRules = {
  main: {
    1: rules(main + 'Update the board and letter before the host replaces history. Recheck unfinished work after a reset.'),
    2: rules(main + 'Leave the next step and open questions for when the user returns.'),
    3: rules(main + 'On return, check Next against the latest request and actual results. Skip completed work.'),
  },
  worker: {
    read: rules(`${lookup} ${report}`),
    edit: rules(`${lookup} ${author}\n\nUpdate only shared material you can edit. Report changes and open checks to the main agent.`),
    context: rules(`Check the supplied project context for relevant findings. Flag anything you cannot verify. ${report}`),
  },
} as const
