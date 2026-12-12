import { readFile } from 'node:fs/promises'
import { parseIdeaChanges } from '../project.mjs'
import { ideas } from '../storage/ideas.mjs'

async function readInput(path) {
  if (path !== '-') return readFile(path, 'utf8')
  if (process.stdin.isTTY) throw Error('Pipe input to --from - or supply a file path.')
  process.stdin.setEncoding('utf8')
  let text = ''
  for await (const chunk of process.stdin) text += chunk
  return text
}

function number(value, label) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error(`Expected a positive ${label}.`)
  return Number(value)
}

export async function ideaCommand(root, key, arg, values) {
  const run = (action, input) => ideas(root, action, input)
  if (key === 'idea list') {
    const query = values.search?.trim().toLowerCase()
    return (await run('list')).reverse().filter(row => !query || [row.text, ...row.points].some(s => s.toLowerCase().includes(query)))
  }
  if (key === 'idea save') {
    if (!values.from) throw Error('Supply --from FILE or --from -. See sft idea save --help.')
    const edits = parseIdeaChanges(JSON.parse(await readInput(values.from)))
    return ideas(root, 'save', edits, { changesOnly: true })
  }
  if (key === 'idea create') return run('create', { text: arg, points: values.point })
  const id = number(arg, 'idea ID')
  if (key === 'idea show') return run('show', { id })
  if (!values.revision) throw Error(`Run sft idea show ${id} --json, then supply --revision N.`)
  const revision = number(values.revision, 'revision')
  if (key === 'idea delete') return run('delete', { id, revision })
  if (values.title === undefined && !values.point && !values['clear-points']) throw Error('Supply --title, --point or --clear-points.')
  if (values.point && values['clear-points']) throw Error('Choose --point or --clear-points.')
  return run('update', { id, revision, text: values.title, points: values['clear-points'] ? [] : values.point })
}
