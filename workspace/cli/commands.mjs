import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  addDecision,
  annotationPage,
  changeLink,
  checkCaseWriter,
  checkDocs,
  codeMap,
  decisionPage,
  docsReview,
  editRecord,
  exportGlossary,
  formatAnnotationPage,
  hintMentions,
  isLinkId,
  knowledgeLabel,
  knowledgeNames,
  knowledgePath,
  linkPath,
  linkView,
  projectView,
  readableMap,
  saveSources,
  shadowImport,
  sourceInventory,
  sourcePath,
  startupMap,
  workspaceProject,
  workspaceSettings,
} from '../project.mjs'
import { openWorkspace, serve } from '../server/lifecycle.mjs'
import { runtime } from '../storage/backup.mjs'
import { projects } from '../storage/catalog.mjs'
import { backupCommand, restoreBackup } from './backup.mjs'
import { caseCommand } from './cases.mjs'
import { commands, fields, help, optionsFor } from './help.mjs'
import { ideaCommand } from './ideas.mjs'
import { readInput } from './input.mjs'
import { itemCommand } from './items.mjs'
import { output, receipt } from './output.mjs'

const { countUsage, usageReport } = await import(new URL('usage.mjs', runtime))

// A leading Markdown bullet is not a short option. Keep "--" and all other CLI parsing intact.
function markdownArgs(args) {
  const result = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') return result.concat(args.slice(i))
    if ((arg === '--point' || fields.includes(arg.slice(2))) && arg.startsWith('--') && /^-\s/.test(args[i + 1]))
      result.push(`${arg}=${args[++i]}`)
    else result.push(arg)
  }
  return result
}

// A bare legacy group like "runbook" can also be a literal source filename.
// Search both. A leading ./ always selects the file, even after its removal.
function sourceFilters(args) {
  return args.flatMap(input => {
    const key = knowledgePath(input)
    if (key === input) return [sourcePath(input)]
    return input.includes(':') ? [key] : [key, input]
  })
}

function bindingInput(root, input) {
  if (typeof input?.path !== 'string' || !Array.isArray(input.sources)) throw Error('Supply a claim path and sources.')
  const key = knowledgePath(input.path)
  if (key !== input.path && !input.path.includes(':') && existsSync(join(root, input.path)))
    throw Error('Ambiguous claim. Use ' + key + ' for the record or ./' + input.path + ' for the file.')
  return {
    ...input,
    path: key === input.path ? sourcePath(input.path) : key,
    sources: input.sources.map(item => (typeof item?.path === 'string' ? { ...item, path: sourcePath(item.path) } : item)),
  }
}

export async function execute() {
  const { values, positionals, tokens } = parseArgs({
    tokens: true,
    args: markdownArgs(process.argv.slice(2)),
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      project: { type: 'string' },
      revision: { type: 'string' },
      'no-open': { type: 'boolean' },
      ...Object.fromEntries(
        [
          'knowledge',
          'glossary',
          'review',
          'focus',
          'history',
          'letters',
          'archive',
          'open',
          'clear-points',
          'check',
          'uncheck',
          'delete',
          'clean',
          'toc',
        ].map(name => [name, { type: 'boolean' }]),
      ),
      ...Object.fromEntries(
        [
          ...fields,
          'startup',
          'after',
          'previous',
          'reflow',
          'reply',
          'search',
          'order',
          'point',
          'from',
          'summary-from',
          'link',
          'unlink',
          'group',
          'until',
          'recipient',
        ].map(name => [name, { type: 'string', multiple: ['source', 'link', 'unlink', 'point'].includes(name) }]),
      ),
    },
  })
  const [group, ...rest] = positionals
  const showHelp = key => {
    const text = help(key)
    countUsage(null, 'sft help')
    return text
  }
  if (!group || group === 'help') return showHelp(rest.join(' '))
  if (group === 'serve' && !rest.length && !values.help) return serve()
  const subgroup = group === 'docs' || group === 'backup' || group === 'case' || group === 'idea'
  const key = subgroup && rest.length ? `${group} ${rest.shift()}` : group
  if (values.help || key === 'docs' || key === 'backup' || key === 'case' || key === 'idea' || !Object.hasOwn(commands, key))
    return showHelp(key)
  const allowed = ['project', 'json', ...optionsFor(key)]
  for (const name of Object.keys(values)) {
    if (!allowed.includes(name)) throw Error(`Option --${name} is unavailable for ${key}. See sft ${key} --help.`)
  }
  for (const name of ['from', 'summary-from']) {
    if (tokens.filter(token => token.kind === 'option' && token.name === name).length > 1) throw Error(`Supply --${name} only once.`)
  }
  const [, , min, max] = commands[key]
  if (group === 'case') {
    const read =
      key === 'case list' || key === 'case show' || (key === 'case item' && rest.length === 2) || (key === 'case prefix' && !rest.length)
    if (!read) await checkCaseWriter(values.project ?? process.cwd())
  }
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
  const reflow = key === 'docs confirm' && (rest.length || values.reflow !== undefined || values.revision !== undefined)
  if (reflow && (!rest.length || !values.reflow || !values.revision || !values.from)) throw Error(help(key))
  if (key === 'docs review' && values.from !== undefined && !rest.length) throw Error(help(key))
  let selection
  if ((key === 'docs confirm' && !reflow) || key === 'source' || key === 'idea save') {
    if (!values.from) throw Error('Supply --from FILE or --from -.')
    selection = JSON.parse(await readInput(values.from))
  }
  if (key === 'usage') {
    const scope = values.project ? await workspaceProject(values.project) : null
    if (values.project && !scope) throw Error('Select a started Shift project with --project PATH.')
    const rows = usageReport(scope?.root)
    if (values.json) return output(rows, true)
    return [
      'Calls  Items  Operation',
      ...rows.map(row => String(row.calls).padStart(5) + '  ' + String(row.items).padStart(5) + '  ' + row.name),
    ].join('\n')
  }
  const project = await workspaceProject(values.project ?? process.cwd())
  const root = project?.root
  if (!root && (values.project || !['web', 'projects', 'settings'].includes(key)))
    throw Error('Select a started Shift project with --project PATH.')
  countUsage(root, 'sft ' + key, key === 'sources' ? Math.max(1, rest.length) : Array.isArray(selection) ? selection.length : 1)
  if (group === 'backup') {
    const data = await backupCommand(project, key, rest, values)
    if (['backup sync', 'backup enable'].includes(key) && data.state.endsWith('-error')) process.exitCode = 1
    return output(data, values.json)
  }
  if (key === 'glossary-export') return output(await exportGlossary(project, values.revision), values.json)
  if (key === 'docs mentions') {
    const report = await hintMentions(project, rest[0])
    if (values.json) return output(report, true)
    const { id, target, candidates, unavailable } = report
    return [
      id + ' — ' + (target ? [target.path + ':' + target.line, target.section].filter(Boolean).join(' → ') : 'Address unavailable'),
      'Candidate mentions in private hints: ' + candidates.length + '. Check the reason against the source.',
      ...candidates.map(row => [row.path, row.section || 'File description', row.state + ' hint: ' + row.hint].join(' → ')),
      ...unavailable.map(path => 'Could not check hints: ' + path),
      ...(target ? ['Declared relations: sft links PATH and sft sources PATH.'] : []),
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
    const result = await saveSources(project, bindingInput(root, selection), values.revision)
    if (!values.json && !values.revision && selection.sources.length)
      console.error(
        'Before confirming, verify the whole claim, including examples. A match only means the selected evidence is unchanged. Saving replaces all sources for this claim.',
      )
    return output(result, values.json)
  }
  if (key === 'annotations') {
    if (Number(!!values.review) + Number(!!values.glossary) + rest.length !== 1)
      throw Error('Use sft annotations PATH, --glossary or --review.')
    if (values.after !== undefined && !/^[1-9]\d*$/.test(values.after)) throw Error('Use --after with a positive ID number.')
    const path = values.glossary ? project.settings.files.glossary : rest[0]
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
    const paths = sourceFilters(rest)
    if (values.focus) {
      const links = await codeMap(project, paths)
      if (values.json) return output(links, true)
      return (
        links
          .map(({ file, selection, lines, path, section }) =>
            [knowledgeLabel(path), section, file, selection, lines ? 'L' + lines : 'review'].filter(Boolean).join(' → '),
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
                (s.currentLines ? ' L' + s.currentLines : '') +
                ' — ' +
                s.state,
            ),
          ].join('\n'),
        )
        .join('\n')
    if (values.review) {
      const review = rows.filter(row => row.state === 'review')
      const unverified = rows.filter(row => row.state === 'unverified')
      if (values.json) return output([...review, ...unverified], true)
      if (!review.length && !unverified.length) return 'No matching sources need review.'
      return ['Review (' + review.length + ')', describe(review), 'Unverified (' + unverified.length + ')', describe(unverified)]
        .filter(Boolean)
        .join('\n')
    }
    return values.json
      ? output(rows, true)
      : describe(rows) || 'No matching source bindings. For shared annotations, use sft annotations PATH.'
  }
  if (key === 'docs review' || reflow) {
    const path = rest[0]
    const query = values.search?.trim().toLowerCase()
    if (query === '') throw Error('Supply nonempty text after --search.')
    const text = values.from === undefined ? undefined : await readInput(values.from)
    const report = await docsReview(project, undefined, rest.length ? { path, text, section: values.reflow } : undefined, query)
    if (!reflow) return output(report, values.json)
    const doc = report.documents[0]
    if (!doc || doc.revision !== values.revision) throw Error('No matching revision. Review the current document again.')
    const item = doc.pending.find(row => row.title === values.reflow)
    if (!item?.change?.reflow) throw Error('Cannot verify a plain paragraph reflow. Review the section manually.')
    selection = [{ path, revision: doc.revision, sections: [{ title: item.title, summary: item.previous }] }]
  }
  if (key === 'docs confirm') {
    const result = await docsReview(project, selection)
    if (result.conflicts.length) process.exitCode = 1
    return output(result, values.json)
  }
  if (key === 'shadow-import' || key === 'shadow-cleanup' || key === 'shadow-toc') {
    const mode =
      key === 'shadow-toc' ? 'update' : values.toc ? 'remove' : key === 'shadow-cleanup' ? 'imported' : values.clean ? 'switch' : undefined
    const result = await shadowImport(project, values.revision, mode)
    if (values.json || !mode) return output(result, values.json)
    if (result.tocMode) {
      const apply = 'sft ' + key + (values.toc ? ' --toc' : '') + ' --revision ' + result.revision
      return [
        result.revision ? 'Preview' : 'Applied',
        result.tocMode + ' — ' + result.blocks + ' contents lists, ' + result.review + ' hints needing review',
        ...result.documents.flatMap(row =>
          row.edit
            ? [
                row.path + ' — ' + (row.conflicts?.join(', ') ?? row.tocState) + ' at line ' + (row.edit.first + 1),
                ...row.edit.before
                  .split(/\r?\n/)
                  .filter(Boolean)
                  .map(line => '- ' + line),
                ...row.edit.replacement
                  .split(/\r?\n/)
                  .filter(Boolean)
                  .map(line => '+ ' + line),
              ]
            : row.toc && row.tocState !== 'current'
              ? [row.path + ' — ' + (row.tocState ?? row.status)]
              : [],
        ),
        result.documents.some(row => row.conflicts)
          ? 'Resolve conflicts and preview again.'
          : result.revision && result.blocks
            ? apply
            : '',
      ]
        .filter(Boolean)
        .join('\n')
    }
    const conflicts = result.documents.filter(row => row.conflicts)
    return [
      result.revision ? 'Preview' : 'Applied',
      result.switching
        ? `Switch to Shadow Docs at ${JSON.stringify(result.roots)}. The map also includes eligible .mdx and .txt files.`
        : 'Previously imported Markdown in Shadow Docs',
      `${result.imported} imports, ${result.comments} shift:summary lines, ${result.review} hints needing review.`,
      ...result.documents.map(
        row =>
          `${row.path} — ${row.conflicts?.join(', ') ?? row.status}, remove ${row.lines.length}, keep ${row.retained.length} markers, review ${row.review.length} hints`,
      ),
      'Review retained markers, frontmatter, contents lists and public pins in context. Use --json for details.',
      conflicts.length
        ? 'Resolve conflicts and preview again.'
        : !result.switching && !result.comments
          ? 'No comments to remove.'
          : result.revision
            ? `Apply with sft ${key}${values.clean ? ' --clean' : ''} --revision ${result.revision}`
            : '',
    ]
      .filter(Boolean)
      .join('\n')
  }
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
  } else if (key === 'links') {
    const [filter] = rest
    const id = filter !== undefined && isLinkId(filter) ? filter : undefined
    const path = filter === undefined || id ? undefined : linkPath(filter)
    const { links } = await linkView(project, false, row => (id ? row.id === id : !path || row.file === path || row.document === path))
    result = values.review ? links.filter(row => row.problem) : links
    if (!values.json && filter !== undefined && !links.length)
      return id ? 'Unknown knowledge link: ' + id + '.' : 'No knowledge links match this path or name.'
    if (values.review && !values.json) {
      if (id && !result.length) return 'Knowledge link ' + id + ' resolves. Inspect with sft links ' + id + '.'
      if (!result.length) return 'No unresolved knowledge links.'
      if (!path && !id) {
        const targets = new Map()
        for (const row of result) {
          const group = targets.get(row.document) ?? { count: 0, topics: new Set() }
          group.count++
          group.topics.add(JSON.stringify([row.file, row.topic]))
          targets.set(row.document, group)
        }
        return [
          `Unresolved links: ${result.length}. Inspect one target with sft links --review PATH.`,
          ...Array.from(targets, ([file, group]) => `${knowledgeLabel(file)} · links: ${group.count} · topics: ${group.topics.size}`),
        ].join('\n')
      }
    }
    if (!values.json)
      return (
        result
          .map(row =>
            [
              row.id,
              knowledgeLabel(row.file),
              '→',
              row.topic,
              '↔',
              knowledgeLabel(row.document),
              row.section,
              row.problem && `(${row.problem})`,
            ]
              .filter(Boolean)
              .join(' '),
          )
          .join('\n') || 'No links. Run sft link --help.'
      )
  } else if (key === 'link' || key === 'unlink') {
    const [file, topic, document, section] = rest
    result =
      key === 'link'
        ? await changeLink(project, 'add', { file: linkPath(file), topic, document: linkPath(document), section })
        : await changeLink(project, 'remove', { id: file })
    if (!values.json && key === 'link') return JSON.stringify({ id: result.id })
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
    const item = key === 'case item' || key === 'idea item'
    if (item) result = await itemCommand(root, group, rest, values)
    else if (group === 'idea') result = await ideaCommand(root, key, rest[0], values, selection)
    else result = await caseCommand(root, key, rest, values)
    const reading = key.endsWith(' list') || key.endsWith(' show') || (item && result.items)
    if (!values.json && !reading && key !== 'case prefix') return receipt(result)
  } else if (key === 'document') {
    const source = project.settings.files.always.includes(rest[0]) ? rest[0] : knowledgePath(rest[0])
    result = await projectView(project, key, source, rest[1])
  } else if (key === 'records' && values.knowledge) {
    if (rest.length) throw Error('Use sft records --knowledge alone. Read a topic with sft document NAME [HEADING].')
    const names = await knowledgeNames(project)
    return values.json ? output(names, true) : names.join('\n') || 'No knowledge records.'
  } else if (key === 'map' && values.startup !== undefined) {
    const preview = await startupMap(project, values.startup)
    if (values.json) return output(preview, true)
    const count = (preview.estimated ? 'about ' : '') + preview.tokens + ' tokens'
    return ['Startup map preview (' + preview.role + ', ' + count + ')', preview.map || 'No map entries.'].join('\n\n')
  } else if (key === 'records' && rest[0] && (knowledgePath(rest[0]) !== rest[0] || knowledgeLabel(rest[0]) !== rest[0])) {
    throw Error('Find names with sft records --knowledge and use sft document NAME [HEADING]. Run sft records to list top-level records.')
  } else if (key === 'map' && !values.json) {
    result = await readableMap(project)
  } else if (key === 'contexts' && values.kind !== undefined) {
    if (rest.length || !['read', 'prepared'].includes(values.kind))
      throw Error('Use sft contexts --kind read or --kind prepared without an ID.')
    result = (await projectView(project, key)).filter(row => (row.kind ?? 'prepared') === values.kind)
  } else result = await projectView(project, key, rest[0], rest[1])
  return output(result, values.json)
}
