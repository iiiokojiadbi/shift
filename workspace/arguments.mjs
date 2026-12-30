import { parseArgs } from 'node:util'
import { commands, fields, optionsFor } from './help.mjs'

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

export function parseCommand(argv) {
  const { values, positionals, tokens } = parseArgs({
    tokens: true,
    args: markdownArgs(argv),
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      project: { type: 'string' },
      revision: { type: 'string' },
      'no-open': { type: 'boolean' },
      ...Object.fromEntries(
        [
          'graph',
          'chat',
          'glossary',
          'review',
          'focus',
          'recheck',
          'history',
          'letters',
          'archive',
          'open',
          'clear-points',
          'check',
          'uncheck',
          'delete',
        ].map(name => [name, { type: 'boolean' }]),
      ),
      ...Object.fromEntries(
        [
          ...fields,
          'startup',
          'after',
          'previous',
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
  const subgroup = group === 'docs' || group === 'backup' || group === 'case' || group === 'idea'
  const key = subgroup && rest.length ? `${group} ${rest.shift()}` : group
  return { values, tokens, group, rest, subgroup, key }
}

export function checkOptions(key, values, common) {
  if (!Object.hasOwn(commands, key)) throw Error('Unknown command.')
  const allowed = [...common, ...optionsFor(key)]
  for (const name of Object.keys(values)) {
    if (!allowed.includes(name)) throw Error(`Option --${name} is unavailable for ${key}. See sft ${key} --help.`)
  }
  return commands[key]
}
