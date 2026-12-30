import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkOptions, parseCommand } from '../arguments.mjs'
import { changesTask, taskCommand } from '../cases/commands.mjs'
import { commands, help } from '../help.mjs'
import {
  addDecision,
  agentName,
  annotationGraph,
  annotationPage,
  chatId,
  checkBindingWriter,
  checkCaseWriter,
  checkDocs,
  codeMap,
  decisionPage,
  docsReview,
  editRecord,
  existingBinding,
  formatAnnotationPage,
  hintMentions,
  knowledgeLabel,
  knowledgePath,
  projectView,
  readableMap,
  readDocuments,
  recordFile,
  saveSources,
  shiftLabel,
  skillNotes,
  sourceInventory,
  sourcePath,
  sourceQueue,
  startupMap,
  workspaceProject,
  workspaceSettings,
} from '../project.mjs'
import { runtime } from '../storage/backup.mjs'
import { projects } from '../storage/catalog.mjs'
import { backupCommand, restoreBackup } from './backup.mjs'
import { readInput } from './input.mjs'
import { output, receipt } from './output.mjs'
import { findWeb } from './web.mjs'

const { countUsage, usageReport } = await import(new URL('usage.mjs', runtime))

function sourceFilter(input) {
  if (input === 'glossary') return '.shift/glossary'
  const key = knowledgePath(input)
  return key === input ? sourcePath(input) : key
}

function publicClaim(row) {
  return { ...row, path: knowledgeLabel(row.path), ...(row.id === row.path ? { id: knowledgeLabel(row.id) } : {}) }
}

function bindingInput(input) {
  if (typeof input?.path !== 'string' || !Array.isArray(input.sources)) throw Error('Supply a claim path and sources.')
  return {
    ...input,
    path: sourceFilter(input.path),
    sources: input.sources.map(item => (typeof item?.path === 'string' ? { ...item, path: sourcePath(item.path) } : item)),
  }
}

export async function execute() {
  const command = parseCommand(process.argv.slice(2))
  const { values, tokens, group, rest, subgroup, key } = command
  const showHelp = key => {
    const text = help(key)
    countUsage(null, 'sft help')
    return text
  }
  if (!group || group === 'help') return showHelp(rest.join(' '))
  if (values.help || key === 'docs' || key === 'backup' || key === 'case' || key === 'idea' || !Object.hasOwn(commands, key))
    return showHelp(key)
  const [, , min, max] = checkOptions(key, values, ['project', 'json'])
  for (const name of ['from', 'summary-from']) {
    if (tokens.filter(token => token.kind === 'option' && token.name === name).length > 1) throw Error(`Supply --${name} only once.`)
  }
  if ((group === 'case' || group === 'idea') && changesTask(command)) await checkCaseWriter(values.project ?? process.cwd())
  if (group === 'case' && (values.from !== undefined || values['summary-from'] !== undefined)) {
    const comment = key.endsWith('comment')
    if (values.from !== undefined && (comment ? rest.length !== min - 1 : values.description !== undefined))
      throw Error(`Use --from instead of inline text. See sft ${key} --help.`)
    if (values['summary-from'] !== undefined && values.summary !== undefined) throw Error('Use --summary or --summary-from.')
    if (values.from === '-' && values['summary-from'] === '-') throw Error('Read stdin only once.')
    if (values.from !== undefined) {
      const text = await readInput(values.from)
      if (comment) rest.push(text)
      else values.description = text
    }
    if (values['summary-from'] !== undefined) values.summary = await readInput(values['summary-from'])
  }
  if (rest.length < min || rest.length > max) throw Error(help(key))
  if (values.project !== undefined && !values.project.trim()) throw Error('Expected a nonempty path after --project.')
  if (key === 'skill') {
    if (values.project) throw Error('Global skill notes have no project.')
    const note = values.from ? JSON.parse(await readInput(values.from)) : undefined
    return output(await skillNotes(rest[0], note, values.revision), true)
  }
  if (key === 'backup restore') {
    if (values.project !== undefined) throw Error('Supply the target folder directly')
    try {
      return output(await restoreBackup(rest), values.json)
    } finally {
      countUsage(existsSync(rest[1]) ? rest[1] : null, 'sft backup restore')
    }
  }
  if (key === 'projects' && !values.project) {
    countUsage(null, 'sft projects')
    return output(await projects(), values.json)
  }
  if (key === 'docs review' && values.from !== undefined && !rest.length) throw Error(help(key))
  if (key === 'source' && (values.recheck ? !rest.length || values.from !== undefined : rest.length)) throw Error(help(key))
  let selection
  if (key === 'docs confirm' || (key === 'source' && !values.recheck) || key === 'idea save') {
    if (!values.from) throw Error('Supply --from FILE or --from -.')
    selection = JSON.parse(await readInput(values.from))
  }
  if (key === 'usage') {
    const scope = values.project ? await workspaceProject(values.project, { reportProblem: true }) : null
    if (values.project && !scope) throw Error('Select a started Shift project with --project PATH.')
    const rows = usageReport(scope?.root)
    if (values.json) return output(rows, true)
    return [
      'Calls  Items  Operation',
      ...rows.map(row => String(row.calls).padStart(5) + '  ' + String(row.items).padStart(5) + '  ' + row.name),
    ].join('\n')
  }
  const project = await workspaceProject(values.project ?? process.cwd(), { reportProblem: true })
  const root = project?.root
  if (!root && (values.project || !['web', 'projects', 'settings'].includes(key)))
    throw Error('Select a started Shift project with --project PATH.')
  countUsage(root, 'sft ' + key, key === 'sources' ? Math.max(1, rest.length) : Array.isArray(selection) ? selection.length : 1)
  if (group === 'backup') {
    const data = await backupCommand(project, key, rest, values)
    if (['backup sync', 'backup enable'].includes(key) && data.state.endsWith('-error')) process.exitCode = 1
    return output(data, values.json)
  }
  if (key === 'docs mentions') {
    const report = await hintMentions(project, rest[0])
    if (report.target) report.target = publicClaim(report.target)
    if (values.json) return output(report, true)
    const { id, target, candidates, unavailable } = report
    return [
      id + ' — ' + (target ? [target.path + ':' + target.line, target.section].filter(Boolean).join(' → ') : 'Address unavailable'),
      'Candidate mentions in private hints: ' + candidates.length + '. Check the reason against the source.',
      ...candidates.map(row => [row.path, row.section || 'File description', row.state + ' hint: ' + row.hint].join(' → ')),
      ...unavailable.map(path => 'Could not check hints: ' + path),
      ...(target ? ['See sft annotations PATH and sft sources PATH.'] : []),
    ].join('\n')
  }
  if (key === 'docs check') {
    const result = await checkDocs(project)
    if (values.json) return output(result, true)
    return [
      result.documents + ' documents, ' + result.issues.length + ' warnings',
      ...result.issues.map(row => row.path + ':' + row.line + ' — ' + row.reason),
    ].join('\n')
  }
  if (key === 'source') {
    await checkBindingWriter(project.root)
    const binding = values.recheck ? await existingBinding(project, sourceFilter(rest[0]), rest[1]) : bindingInput(selection)
    const result = await saveSources(project, binding, values.revision, values.recheck ? { recheck: true } : undefined)
    if (!values.json && result.revision && binding.sources.length && !result.navigationOnly)
      console.error(
        values.recheck
          ? 'Verify the entire claim against these selections. Repeat with --revision REV only if the reason still applies.'
          : 'Before confirming, verify the whole claim, including examples. A match only means the selected evidence is unchanged. Saving replaces all sources for this claim.',
      )
    return output(publicClaim(result), values.json)
  }
  if (values.chat && (!chatId(rest[0]) || (key === 'annotations' && !values.graph)))
    throw Error('Use --chat with document or annotations --graph and a global chat ID such as C#1.')
  if (key === 'annotations') {
    if (values.graph) {
      if (values.after || values.review || values.glossary) throw Error('Use --graph alone or with a path or annotation ID.')
      const ref = rest[0]
      return output(await annotationGraph(project, ref?.startsWith('#') || values.chat ? { annotation: ref } : { path: ref }), true)
    }
    if (Number(!!values.review) + Number(!!values.glossary) + rest.length !== 1)
      throw Error('Use sft annotations PATH, --glossary or --review.')
    if (values.after !== undefined && !/^[1-9]\d*$/.test(values.after)) throw Error('Use --after with a positive ID number.')
    const path = values.glossary ? '.shift/glossary' : rest[0]
    const page = await annotationPage(
      project,
      values.review ? 'review' : 'at',
      path,
      values.after === undefined ? undefined : '#' + values.after,
    )
    if (values.json) return output(page, true)
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
    const target = values.project === undefined ? '' : ' --project=' + quote(values.project)
    const selector = values.review ? '--review' : values.glossary ? '--glossary' : '-- ' + quote(path)
    return formatAnnotationPage(page, page.next && 'Next: sft annotations --after ' + page.next.slice(1) + target + ' ' + selector)
  }
  if (key === 'sources') {
    if (values.focus && values.review) throw Error('Use --review for pending checks or --focus for starting points, separately.')
    const paths = rest.map(sourceFilter)
    if (values.focus) {
      const links = await codeMap(project, paths)
      if (values.json) return output(links.map(publicClaim), true)
      return (
        links
          .map(({ file, selection, lines, path, section, note, routeOnly, routeState, routeLines, previousLines }) =>
            [
              knowledgeLabel(path),
              section,
              file,
              selection,
              routeOnly
                ? [routeState, routeLines && 'L' + routeLines, previousLines && '(was L' + previousLines + ')'].filter(Boolean).join(' ')
                : lines
                  ? 'L' + lines
                  : 'review',
              note,
            ]
              .filter(Boolean)
              .join(' → '),
          )
          .join('\n') || 'No selected starting points.'
      )
    }
    const rows = await sourceInventory(project, paths)
    const describe = group =>
      group
        .map(row =>
          [
            [knowledgeLabel(row.path), row.section].filter(Boolean).join(' → ') + ' — ' + row.state + ' (record: ' + row.owner.state + ')',
            '  ' + (row.at ? row.at + ' — ' : '') + row.reason,
            ...row.sources.map(
              s =>
                '  ' +
                (s.focus ? '* ' : '') +
                s.path +
                ' ' +
                (s.symbol ?? s.pointer ?? s.section ?? '') +
                (s.currentLines ? ' L' + s.currentLines : s.routeOnly && s.lines ? ' (was L' + s.lines + ')' : '') +
                ' — ' +
                s.state +
                (s.routeOnly ? ' (route only)' : '') +
                (s.note ? ' — ' + s.note : ''),
            ),
          ].join('\n'),
        )
        .join('\n')
    if (values.review) {
      const { review, unverified } = sourceQueue(rows)
      if (values.json) return output([...review, ...unverified].map(publicClaim), true)
      if (!review.length && !unverified.length) return 'No matching sources need review.'
      return ['Review (' + review.length + ')', describe(review), 'Unverified (' + unverified.length + ')', describe(unverified)]
        .filter(Boolean)
        .join('\n')
    }
    return values.json
      ? output(rows.map(publicClaim), true)
      : describe(rows) || 'No matching source bindings. For shared annotations, use sft annotations PATH.'
  }
  if (key === 'docs review') {
    const path = rest[0]
    const query = values.search?.trim().toLowerCase()
    if (query === '') throw Error('Supply nonempty text after --search.')
    const text = values.from === undefined ? undefined : await readInput(values.from)
    return output(await docsReview(project, undefined, rest.length ? { path, text } : undefined, query), values.json)
  }
  if (key === 'docs confirm') {
    const result = await docsReview(project, selection)
    if (result.conflicts.length) process.exitCode = 1
    return output(result, values.json)
  }
  if (key === 'settings') return output(workspaceSettings(root), values.json)
  let result
  if (key === 'projects') result = await projects()
  else if (key === 'web' && rest.length) {
    if (!root || rest.length !== 1 || !['enable', 'disable'].includes(rest[0]))
      throw Error('In a started project use sft web enable or disable.')
    const path = join(root, '.shift', 'web.enabled')
    if (rest[0] === 'enable') {
      await findWeb(root)
      await writeFile(path, '', { flag: 'a', mode: 0o600 })
    } else await rm(path, { force: true })
    result = `Automatic workspace start: ${rest[0]}`
  } else if (key === 'web') {
    const { openWorkspace } = await findWeb(root)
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
      result = values.json ? decisionPage(saved.text, page, true) : { page, group: values.group.trim(), revision: saved.revision }
    }
  } else if (subgroup) {
    result = await taskCommand(root, command, selection)
    if (!values.json && changesTask(command) && key !== 'case prefix') return receipt(result)
  } else if (key === 'document') {
    if (values.chat || (chatId(rest[0]) && !project.settings.files.always.includes(rest[0]))) {
      result = await readDocuments(project, { role: 'main' }, rest[1] ? { name: rest[0], section: rest[1] } : { annotation: rest[0] })
    } else {
      const source = project.settings.files.always.includes(rest[0]) ? rest[0] : knowledgePath(rest[0])
      result = await projectView(project, key, source, rest[1])
    }
  } else if (key === 'records') {
    if (!rest.length) result = (await projectView(project, key)).map(row => ({ ...row, name: agentName(row.name) }))
    else if (rest[0] === 'map') result = await readableMap(project, values.json)
    else if (['board', 'glossary'].includes(rest[0])) result = await projectView(project, key, recordFile(rest[0]))
    else throw Error('Unknown Shift record. Use sft records to list available names.')
  } else if (key === 'map' && values.startup !== undefined) {
    const preview = await startupMap(project, values.startup)
    if (values.json) return output(preview, true)
    const count = (preview.estimated ? 'about ' : '') + preview.tokens + ' tokens'
    return ['Startup map preview (' + preview.role + ', ' + count + ')', preview.map || 'No map entries.'].join('\n\n')
  } else if (key === 'map') {
    result = await readableMap(project, values.json)
  } else if (key === 'contexts' && values.kind !== undefined) {
    if (rest.length || !['read', 'prepared'].includes(values.kind))
      throw Error('Use sft contexts --kind read or --kind prepared without an ID.')
    result = (await projectView(project, key)).filter(row => row.kind === values.kind)
  } else result = await projectView(project, key, rest[0], rest[1])
  if (key === 'history' && !values.json && !rest.length) result = result.map(row => ({ ...row, id: shiftLabel(row.id) }))
  return output(result, values.json)
}
