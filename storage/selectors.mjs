// Parse a single explicitly selected file. Never execute project code.
import { parse, parseExpression } from '@babel/parser'

function location(text, node) {
  const first = text.slice(0, node.start).split('\n').length
  const after = first + text.slice(node.start, node.end).split('\n').length
  return { first, after }
}

export function jsonSelector(text) {
  // Reject JS syntax, including comments. Walk the syntax tree to retain
  // exact numbers and reject duplicate keys instead of accepting the last.
  JSON.parse(text)
  const root = parseExpression(text)
  const objects = new Map()
  function visit(node) {
    if (node.type === 'ArrayExpression') node.elements.forEach(visit)
    if (node.type !== 'ObjectExpression') return
    const fields = new Map()
    objects.set(node, fields)
    for (const { key, value } of node.properties) {
      if (fields.has(key.value)) throw Error('Ambiguous JSON key')
      fields.set(key.value, value)
      visit(value)
    }
  }
  visit(root)
  return pointer => {
    let node = root
    for (const segment of pointer.slice(1).split('/')) {
      const name = segment.replaceAll('~1', '/').replaceAll('~0', '~')
      node = node.type === 'ArrayExpression' && /^(0|[1-9]\d*)$/.test(name) ? node.elements[Number(name)] : objects.get(node)?.get(name)
      if (!node) throw Error('Missing JSON key')
    }
    return { ...location(text, node), value: text.slice(node.start, node.end) }
  }
}

function names(pattern) {
  switch (pattern?.type) {
    case 'Identifier':
      return [pattern.name]
    case 'RestElement':
      return names(pattern.argument)
    case 'AssignmentPattern':
      return names(pattern.left)
    case 'ArrayPattern':
      return pattern.elements.flatMap(names)
    case 'ObjectPattern':
      return pattern.properties.flatMap(row => names(row.value ?? row))
    default:
      return []
  }
}

// Keep the enclosing statements for a code range. The same lines can move
// into a comment, a different function or another branch without changing.
export function codeSelector(text, path) {
  const plugins = []
  if (/\.[cm]?tsx?$/.test(path)) plugins.push('typescript')
  if (/\.[jt]sx$/.test(path)) plugins.push('jsx')
  const { program, comments } = parse(text, { sourceType: 'unambiguous', plugins })
  const slice = node => text.slice(node.start, node.end)
  const imports = program.body.filter(s => ['ImportDeclaration', 'TSImportEqualsDeclaration'].includes(s.type)).map(slice)
  // Anchor line numbers count LF only. Use source offsets for the AST
  // even when other JS line terminators occur inside a line.
  const starts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  const declarations = new Map()
  for (const statement of program.body) {
    const node = statement.declaration ?? statement
    const identifiers = node.declarations?.flatMap(item => names(item.id)) ?? names(node.id)
    for (const name of identifiers) {
      if (name) declarations.set(name, declarations.has(name) ? null : statement)
    }
  }
  return {
    symbol(name) {
      const node = declarations.get(name)
      if (!node) throw Error('Missing or ambiguous declaration')
      return { ...location(text, node), snippet: slice(node), value: JSON.stringify([imports, slice(node)]) }
    },
    context(first, after) {
      const overlaps = node => node.start < (starts[after] ?? text.length) && node.end > starts[first]
      return JSON.stringify([imports, program.body.filter(overlaps).map(slice), comments.filter(overlaps).map(slice)])
    },
  }
}
