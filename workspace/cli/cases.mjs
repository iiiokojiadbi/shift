import { workspaceSettings } from '../project.mjs'
import { cases, statuses } from '../storage/cases.mjs'
import { visibleCards } from '../visibility.mjs'
import { fields } from './help.mjs'

export async function caseCommand(root, key, rest, values) {
  if (key === 'case list') {
    const { archive, open, status, criteria, order } = values
    if (status !== undefined && !statuses.includes(status)) throw Error(`Choose a status from: ${statuses.join(', ')}`)
    if (criteria !== undefined && !['any', 'todo', 'none'].includes(criteria)) throw Error('Choose --criteria any, todo or none.')
    if (order !== undefined && !['number', 'recent', 'title'].includes(order)) throw Error('Choose --order number, recent or title.')
    const rows = await cases(root, 'list', { archived: archive })
    return visibleCards(
      rows,
      { state: open ? 'open' : '', status, criteria, order },
      order === 'title' ? workspaceSettings(root).ui.language : undefined,
    )
  }
  const action = key.slice(5),
    [id, text] = rest
  const input = Object.fromEntries(fields.filter(f => values[f] !== undefined).map(f => [f, values[f]]))
  if (values.source) {
    delete input.source
    input.sources = values.source.length === 1 && values.source[0] === '' ? [] : values.source
  }
  function relation(value, linked) {
    const match = /^([A-Z][A-Z0-9]{0,11}-[1-9]\d*)(?::([1-9]\d*))?$/.exec(value)
    if (!match) throw Error('Use ID or ID:REV for each linked case.')
    return { id: match[1], linked, revision: match[2] ? Number(match[2]) : undefined }
  }
  if (values.link || values.unlink)
    input.relations = [...(values.link ?? []).map(id => relation(id, true)), ...(values.unlink ?? []).map(id => relation(id, false))]
  if (action === 'edit' && !Object.keys(input).length) throw Error('Supply a field to change. See sft case edit --help.')
  if (input.status && !statuses.includes(input.status)) throw Error(`Choose a status from: ${statuses.join(', ')}`)
  if (action === 'prefix') {
    if (values.previous !== undefined && id === undefined) throw Error('Supply a new prefix with --previous.')
    return cases(root, 'prefix', { prefix: id, previous: values.previous })
  } else if (['edit', 'archive', 'restore', 'edit-comment', 'delete-comment'].includes(action)) {
    if (!values.revision || !/^[1-9]\d*$/.test(values.revision))
      throw Error(`Read the current revision with sft case show ${id} --json, then supply --revision N.`)
    Object.assign(input, { id, revision: Number(values.revision) })
    if (action.endsWith('-comment')) {
      if (!/^[1-9]\d*$/.test(text)) throw Error('Comment numbers start at 1')
      return cases(root, action === 'edit-comment' ? 'editComment' : 'deleteComment', {
        ...input,
        index: Number(text) - 1,
        text: rest[2],
      })
    } else {
      if (action !== 'edit') input.archived = action === 'archive'
      return cases(root, 'update', input)
    }
  } else if (action === 'comment') {
    if (values.reply === undefined && values.revision === undefined) return cases(root, action, { id, text })
    if (values.reply === undefined) throw Error('Nothing posted. For a plain comment omit --revision. To quote, add --reply NUMBER.')
    if (values.revision === undefined)
      throw Error('Nothing posted. Read the current card, verify the quote, then pass --reply NUMBER --revision N.')
    for (const name of ['reply', 'revision']) {
      if (!/^[1-9]\d*$/.test(values[name]) || !Number.isSafeInteger(Number(values[name])))
        throw Error('Nothing posted. Use a positive integer for --' + name + '.')
    }
    return cases(root, action, { id, text, replyTo: Number(values.reply) - 1, revision: Number(values.revision) })
  } else if (action === 'create') return cases(root, action, { ...input, title: id || input.title })
  else return cases(root, action, { id })
}
