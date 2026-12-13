import { cases } from '../storage/cases.mjs'
import { ideas } from '../storage/ideas.mjs'

// Read item numbers from the same revision and parser as the editor. The
// storage transaction checks the caller's revision again on publication.
export async function itemCommand(root, group, args, values) {
  const idea = group === 'idea'
  const [idArg, ...rest] = args
  const field = idea ? 'points' : rest.shift()
  const [position, text] = rest
  const checks = field === 'criteria'
  if (!idea && !checks && field !== 'decision') throw Error('Choose criteria or decision. See sft case item --help.')
  if (idea && (!/^[1-9]\d*$/.test(idArg) || !Number.isSafeInteger(Number(idArg)))) throw Error('Expected a positive idea ID.')
  const id = idea ? Number(idArg) : idArg
  const run = idea ? ideas : cases
  const read = `sft ${group} show ${id} --json`
  const usage = `See sft ${group} item --help.`
  const row = await run(root, 'show', { id })
  if (checks && row.kind === 'epic') throw Error('Acceptance criteria are only available on cases.')
  const revision = row.revision
  if (position !== undefined && values.revision !== String(revision))
    throw Error(
      `${values.revision ? 'Revision conflict' : 'Missing revision'}. Run ${read} and reconsider the edit before using --revision N.`,
    )
  const parser = idea ? null : await import('./case-list.mjs')
  const list = parser?.caseList(field, row[field])
  const items = list ? list.initial.slice() : row.points.map((text, id) => ({ id, text }))
  if (position === undefined) {
    if (values.revision !== undefined || values.delete || values.check || values.uncheck) throw Error(`Specify an item number. ${usage}`)
    return { id, revision, items: items.map(({ text, done }, index) => ({ number: index + 1, text, done: checks ? done : undefined })) }
  }

  const add = position === 'new'
  const index = add ? items.length : Number(position) - 1
  if (!add && (!/^[1-9]\d*$/.test(position) || !items[index]))
    throw Error(`Unknown item. Run sft ${group} item ${id}${idea ? '' : ` ${field}`} to check the numbers.`)
  const toggle = values.check || values.uncheck
  if (toggle && (!checks || (values.check && values.uncheck))) throw Error(`Choose --check or --uncheck for criteria only. ${usage}`)
  if (values.delete) {
    if (text !== undefined || toggle || add) throw Error(`Use --delete with an existing number only. ${usage}`)
    items.splice(index, 1)
  } else {
    if (text === undefined && (!toggle || add)) throw Error(`Supply item text or an action. ${usage}`)
    if (text !== undefined && (!text.trim() || (checks && /[\r\n]/.test(text))))
      throw Error('Supply nonempty text. A criterion must fit on one line.')
    const item = items[index] ?? { id: index, done: false }
    items[index] = { ...item, text: text ?? item.text, done: toggle ? !!values.check : item.done }
  }
  const updated = list ? list.serialize(items) : items.map(item => item.text)
  if (list) {
    // Markdown can turn a block into several items. Never silently change the numbering.
    const parsed = parser.caseList(field, updated).initial
    const normalized = value => value.replaceAll('\r\n', '\n')
    if (
      parsed.length !== items.length ||
      parsed.some((entry, i) => normalized(entry.text) !== normalized(items[i].text) || entry.done !== items[i].done)
    )
      throw Error(`Markdown changed the item boundaries. Read ${read} and use sft case edit --${field} to replace the list.`)
  }
  return run(root, 'update', { id, revision, [field]: updated })
}
