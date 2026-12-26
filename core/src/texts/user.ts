const lookup =
  'Before starting from scratch, check the map for a relevant explanation or a known trap. Verify that it still applies to this task.'
const author = `Keeping Shift records current is your responsibility. Within your role, decide what to update and when. Make routine updates without asking the user unless explicit approval is required.

Give the next reader information when it helps them decide what to do next. As soon as you verify a useful finding, improve the closest existing document or note. Say when it applies and how to check it. Leave a correct, easy-to-find answer alone. If the answer depends on several passages, check whether the next reader could tell that they apply together.`
const report = 'Tell the main agent what you found, where it applies, how to check it and what needs updating.'

function rules(body: string) {
  return `## Working with Shift

Save yourself a second investigation. Shift helps you reuse what you have already learned about this project, even if you come back in a new chat. Your next session or another agent may have the project but none of this conversation.

${body}`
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
