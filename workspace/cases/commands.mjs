import { checkOptions, parseCommand } from '../arguments.mjs'
import { help } from '../help.mjs'
import { workspaceSettings } from '../project.mjs'
import { caseCommand } from './cards.mjs'
import { ideaCommand } from './groups.mjs'
import { itemCommand } from './items.mjs'

export function changesTask({ key, rest }) {
  return !(
    key.endsWith(' list') ||
    key.endsWith(' show') ||
    (key === 'case item' && rest.length === 2) ||
    (key === 'idea item' && rest.length === 1) ||
    (key === 'case prefix' && !rest.length)
  )
}

export async function taskCommand(root, { group, key, rest, values }, selection) {
  if (key === 'case item' || key === 'idea item') return itemCommand(root, group, rest, values)
  if (group === 'idea') return ideaCommand(root, key, rest[0], values, selection)
  return caseCommand(root, key, rest, values)
}

// A host supplies the verified project. Keep shell, stdin, file inputs and project
// discovery out of this interface, even when new commands join the CLI.
export async function hostTasks(root, args) {
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw Error('Expected an array of task arguments.')
  if (args.length === 1 && args[0] === 'settings') return { value: workspaceSettings(root).cases }
  const input = parseCommand(args)
  const { group, key, rest, values } = input
  if ((group !== 'case' && group !== 'idea') || key === 'idea save') throw Error('Use case or idea with inline arguments.')
  if (values.from !== undefined || values['summary-from'] !== undefined || values.project !== undefined)
    throw Error('Use inline text in the current project.')
  if (key === group || values.help) return { value: help(key, true) }
  const [, , min, max] = checkOptions(key, values, ['json'])
  if (rest.length < min || rest.length > max) throw Error(help(key, true))
  const value = await taskCommand(root, input)
  return { value, changed: changesTask(input) }
}
