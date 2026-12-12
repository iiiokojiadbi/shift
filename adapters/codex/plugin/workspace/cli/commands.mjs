import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { addDecision, decisionPage, editRecord, projectView, workspaceProject, workspaceSettings } from '../project.mjs'
import { openWorkspace, serve } from '../server/lifecycle.mjs'
import { cases, statuses } from '../storage/cases.mjs'
import { projects } from '../storage/catalog.mjs'
import { output } from './output.mjs'

const commands = {
  web: ['[enable|disable] [--no-open]', 'Open this project or the global overview', 0, 1, 'web enable'],
  settings: ['', 'Read effective workspace settings for this project or the global defaults', 0, 0, 'settings --json'],
  projects: ['', 'List registered Shift projects', 0, 0, 'projects --json'],
  'case prefix': ['[PREFIX]', 'Read or set the project prefix for new cards', 0, 1, 'case prefix SHIFT'],
  'case edit-comment': [
    'ID NUMBER TEXT --revision N',
    'Replace a comment by its one-based number',
    3,
    3,
    'case edit-comment CASE-1 1 "Updated" --revision 2',
  ],
  'case delete-comment': [
    'ID NUMBER --revision N',
    'Remove a comment by its one-based number',
    2,
    2,
    'case delete-comment CASE-1 1 --revision 3',
  ],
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
  decisions: [
    '[permanent [[RULE] --group NAME [--recipient main|all|worker]] | temporary [RULE --group NAME --until EVENT]]',
    'Read decisions, add a rule or set a permanent group recipient',
    0,
    2,
    'decisions temporary "Keep the old path" --group Storage --until "Migration is verified"',
  ],
  map: ['', 'Read the documentation map', 0, 0, 'map'],
  document: ['PATH [HEADING]', 'Read a mapped document or section', 1, 2, 'document docs/guide.md "Getting started"'],
  contexts: ['[ID]', 'Inspect prepared blocks and successful Shift document reads', 0, 1, 'contexts --json'],
  history: ['[SHIFT-ID]', 'Read saved shifts or one snapshot', 0, 1, 'history s-0000000000000001'],
}
const fields = ['title', 'description', 'source', 'criteria', 'decision', 'summary', 'status', 'kind', 'parent']
function optionsFor(key) {
  if (key === 'decisions') return ['group', 'until', 'recipient']
  if (key === 'case create') return [...fields.filter(field => field !== 'title'), 'link']
  if (key === 'case edit') return ['revision', ...fields, 'link', 'unlink']
  if (['case archive', 'case restore', 'case edit-comment', 'case delete-comment'].includes(key)) return ['revision']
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
    ...(options.includes('--kind')
      ? [
          'Kinds: case, epic. Use --parent ID to link a case to an epic or --parent "" to detach it.',
          'Use --link ID on an epic to add a case. Repeat --source for multiple sources. Use --source "" to clear them.',
          'Use one checkbox per line in --criteria and Markdown bullets in --decision. Comments and criteria are for cases only.',
        ]
      : []),
    `Example: sft ${example}`,
  ].join('\n')
}
// A leading Markdown bullet is not a short option. Keep "--" and all other CLI parsing intact.
function markdownArgs(args) {
  const result = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') return result.concat(args.slice(i))
    if (fields.includes(arg.slice(2)) && arg.startsWith('--') && /^-\s/.test(args[i + 1])) result.push(`${arg}=${args[++i]}`)
    else result.push(arg)
  }
  return result
}

export async function execute() {
  const { values, positionals } = parseArgs({
    args: markdownArgs(process.argv.slice(2)),
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      project: { type: 'string' },
      revision: { type: 'string' },
      'no-open': { type: 'boolean' },
      archive: { type: 'boolean' },
      ...Object.fromEntries(
        [...fields, 'link', 'unlink', 'group', 'until', 'recipient'].map(name => [
          name,
          { type: 'string', multiple: ['source', 'link', 'unlink'].includes(name) },
        ]),
      ),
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
  if (!root && (values.project || !['web', 'projects', 'settings'].includes(key)))
    throw Error('Select a started Shift project with --project PATH.')
  if (key === 'settings') return output(workspaceSettings(root), values.json)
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
  } else if (key === 'decisions') {
    const [page, text] = rest
    if (page !== undefined && !['permanent', 'temporary'].includes(page)) throw Error('Choose permanent or temporary.')
    if (text === undefined && !(page === 'permanent' && values.recipient !== undefined)) {
      if (values.group !== undefined || values.until !== undefined || values.recipient !== undefined)
        throw Error('Supply a rule with --group or --until.')
      const source = await projectView(project, key)
      result = page ? decisionPage(source, page, true) : source
      if (result === null) throw Error('Read the legacy record with sft decisions.')
    } else {
      const current = await editRecord(project, key)
      const updated = addDecision(current.text, page, values.group, text, values.until, values.recipient)
      const saved = await editRecord(project, key, undefined, { revision: current.revision, text: updated })
      result = decisionPage(saved.text, page, true)
    }
  } else if (group === 'case') {
    const action = key.slice(5),
      [id, text] = rest
    const input = Object.fromEntries(fields.filter(f => values[f] !== undefined).map(f => [f, values[f]]))
    if (values.source) {
      delete input.source
      input.sources = values.source.length === 1 && values.source[0] === '' ? [] : values.source
    }
    if (values.link || values.unlink)
      input.relations = [
        ...(values.link ?? []).map(id => ({ id, linked: true })),
        ...(values.unlink ?? []).map(id => ({ id, linked: false })),
      ]
    if (action === 'edit' && !Object.keys(input).length) throw Error('Supply a field to change. See sft case edit --help.')
    if (input.status && !statuses.includes(input.status)) throw Error(`Choose a status from: ${statuses.join(', ')}`)
    if (action === 'prefix') result = await cases(root, 'prefix', { prefix: id })
    else if (['edit', 'archive', 'restore', 'edit-comment', 'delete-comment'].includes(action)) {
      if (!values.revision || !/^[1-9]\d*$/.test(values.revision))
        throw Error(`Read the current revision with sft case show ${id} --json, then supply --revision N.`)
      Object.assign(input, { id, revision: Number(values.revision) })
      if (action.endsWith('-comment')) {
        if (!/^[1-9]\d*$/.test(text)) throw Error('Comment numbers start at 1')
        result = await cases(root, action === 'edit-comment' ? 'editComment' : 'deleteComment', {
          ...input,
          index: Number(text) - 1,
          text: rest[2],
        })
      } else {
        if (action !== 'edit') input.archived = action === 'archive'
        result = await cases(root, 'update', input)
      }
    } else if (action === 'comment') result = await cases(root, action, { id, text })
    else if (action === 'create') result = await cases(root, action, { ...input, title: id || input.title })
    else result = await cases(root, action, { id, archived: values.archive })
  } else result = await projectView(project, key, rest[0], rest[1])
  return output(result, values.json)
}
