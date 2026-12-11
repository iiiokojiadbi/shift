import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { projectView, workspaceProject } from '../project.mjs'
import { openWorkspace, serve } from '../server/lifecycle.mjs'
import { cases, statuses } from '../storage/cases.mjs'
import { projects } from '../storage/catalog.mjs'
import { output } from './output.mjs'

const commands = {
  web: ['[enable|disable] [--no-open]', 'Open this project or the global overview', 0, 1, 'web enable'],
  projects: ['', 'List registered Shift projects', 0, 0, 'projects --json'],
  'case list': ['[--archive]', 'List active or archived cases', 0, 0, 'case list --archive'],
  'case show': ['ID', 'Read a case, its decisions and comments', 1, 1, 'case show CASE-1 --json'],
  'case create': [
    'TITLE [--description TEXT]',
    'Create a case',
    1,
    1,
    'case create "Verify the archive" --criteria "Read the saved letter"',
  ],
  'case edit': [
    'ID --revision N [--title TEXT] [--status STATUS]',
    'Change fields from the revision you read',
    1,
    1,
    'case edit CASE-1 --revision 2 --status "In Progress"',
  ],
  'case comment': ['ID TEXT', 'Append a comment', 2, 2, 'case comment CASE-1 "Verified the saved letter"'],
  'case archive': ['ID --revision N', 'Move a case to the archive', 1, 1, 'case archive CASE-1 --revision 3'],
  'case restore': ['ID --revision N', 'Restore an archived case', 1, 1, 'case restore CASE-1 --revision 4'],
  decisions: ['', 'Read the current owner decisions', 0, 0, 'decisions'],
  map: ['', 'Read the documentation map', 0, 0, 'map'],
  document: ['PATH [HEADING]', 'Read a mapped document or section', 1, 2, 'document docs/guide.md "Getting started"'],
  contexts: ['[ID]', 'Inspect prepared blocks and successful Shift document reads', 0, 1, 'contexts --json'],
  history: ['[SHIFT-ID]', 'Read saved shifts or one snapshot', 0, 1, 'history s-0000000000000001'],
}
const fields = ['title', 'description', 'source', 'criteria', 'decision', 'summary', 'status', 'shiftId']
function optionsFor(key) {
  if (key === 'case create') return fields.filter(field => field !== 'title')
  if (key === 'case edit') return ['revision', ...fields]
  if (key === 'case archive' || key === 'case restore') return ['revision']
  if (key === 'case list') return ['archive']
  if (key === 'web') return ['no-open']
  return []
}
function help(key = '') {
  const group = key === 'case'
  if (!key || group) {
    return `${Object.entries(commands)
      .filter(([name]) => !group || name.startsWith('case '))
      .map(([name, [args, hint]]) => `  sft ${[name, args].filter(Boolean).join(' ')}  — ${hint}`)
      .join('\n')}\n\nUse --project PATH to select a project, --json for structured output, or COMMAND --help for an example.`
  }
  if (!Object.hasOwn(commands, key)) throw Error(`Unknown command "${key}". See sft --help.`)
  const [args, hint, , , example] = commands[key]
  const options = optionsFor(key).map(name => `--${name}`)
  return [
    hint,
    `Usage: sft ${key} ${args}`.trimEnd(),
    `Options: ${[...options, '--project PATH', '--json'].join(', ')}`,
    ...(options.includes('--status') ? [`Statuses: ${statuses.join(', ')}`] : []),
    `Example: sft ${example}`,
  ].join('\n')
}
export async function execute() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      project: { type: 'string' },
      revision: { type: 'string' },
      'no-open': { type: 'boolean' },
      archive: { type: 'boolean' },
      ...Object.fromEntries(fields.map(name => [name, { type: 'string' }])),
    },
  })
  const [group, ...rest] = positionals
  if (!group || group === 'help') return help(rest.join(' '))
  if (group === 'serve' && !rest.length && !values.help) return serve()
  const key = group === 'case' && rest.length ? `case ${rest.shift()}` : group
  if (values.help || key === 'case' || !Object.hasOwn(commands, key)) return help(key)
  const allowed = ['project', 'json', ...optionsFor(key)]
  for (const name of Object.keys(values)) {
    if (!allowed.includes(name)) throw Error(`Option --${name} is unavailable for ${key}. See sft ${key} --help.`)
  }
  const [, , min, max] = commands[key]
  if (rest.length < min || rest.length > max) throw Error(`Usage: sft ${key} ${commands[key][0]}`)
  if (key === 'projects' && !values.project) return output(await projects(), values.json)
  const project = await workspaceProject(values.project || process.cwd())
  const root = project?.root
  if (!root && (values.project || !['web', 'projects'].includes(key))) throw Error('Select a started Shift project with --project PATH.')
  let result
  if (key === 'projects') result = await projects()
  else if (key === 'web' && rest.length) {
    if (!root || rest.length !== 1 || !['enable', 'disable'].includes(rest[0]))
      throw Error('In a started project use sft web enable or disable.')
    const path = join(root, '.shift', 'web.enabled')
    if (rest[0] === 'enable') await writeFile(path, '', { flag: 'a', mode: 0o600 })
    else await rm(path, { force: true })
    result = `Automatic workspace start: ${rest[0]}`
  } else if (key === 'web') {
    result = await openWorkspace(root ? await projects(root) : null, !values['no-open'])
    if (!values.json) return result.url
  } else if (group === 'case') {
    const action = key.slice(5),
      [id, text] = rest
    const input = Object.fromEntries(fields.filter(f => values[f] !== undefined).map(f => [f, values[f]]))
    if (action === 'edit' && !Object.keys(input).length) throw Error('Supply a field to change. See sft case edit --help.')
    if (input.status && !statuses.includes(input.status)) throw Error(`Choose a status from: ${statuses.join(', ')}`)
    if (['edit', 'archive', 'restore'].includes(action)) {
      if (!values.revision || !/^[1-9]\d*$/.test(values.revision))
        throw Error(`Read the current revision with sft case show ${id} --json, then supply --revision N.`)
      Object.assign(input, { id, revision: Number(values.revision) })
      if (action !== 'edit') input.archived = action === 'archive'
      result = await cases(root, 'update', input)
    } else if (action === 'comment') result = await cases(root, action, { id, text })
    else if (action === 'create') result = await cases(root, action, { ...input, title: id || input.title })
    else result = await cases(root, action, { id, archived: values.archive })
  } else result = await projectView(project, key, rest[0], rest[1])
  return output(result, values.json)
}
