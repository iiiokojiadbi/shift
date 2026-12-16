// MDX is read as source. Skip multiline expressions, module declarations
// and JSX attributes while retaining Markdown children between tags.
export function mdxCode(lines: readonly string[], fenced: (at: number) => boolean) {
  const code = new Set<number>()
  let tag = false
  let moduleLine = false
  let continuation = false
  let quote = ''
  let comment = false
  let depth = 0
  for (const [at, raw] of lines.entries()) {
    const line = at ? raw : raw.replace(/^\uFEFF/, '')
    if (!tag && !depth && !quote && !comment) {
      if (!continuation && fenced(at)) continue
      moduleLine = continuation || /^(?:import|export)\s/.test(line)
    }
    if (tag || depth || quote || comment || moduleLine) code.add(at)
    let last = ''
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!
      if (comment) {
        if (line.startsWith('*/', i)) {
          comment = false
          i++
        }
      } else if (quote) {
        if (ch === '\\') i++
        else if (ch === quote) quote = ''
      } else if (ch === '\\') i++
      else if (depth || moduleLine) {
        if (line.startsWith('//', i)) break
        if (line.startsWith('/*', i)) {
          comment = true
          i++
        } else if (!/\s/.test(ch)) {
          // A regexp at the start of an expression may itself contain braces or quotes.
          if (ch === '/' && (!last || '=(:,[!&|?'.includes(last) || /(?:=>|\b(?:return|throw|yield|case))\s*$/.test(line.slice(0, i)))) {
            const literal = /^\/(?:\\.|[^\x2f\\[]|\[(?:\\.|[^\]\\])*\])+\/[a-z]*/.exec(line.slice(i))
            if (literal) i += literal[0].length - 1
          } else if (ch === '"' || ch === "'" || ch === '`') quote = ch
          else if ('{[('.includes(ch)) depth++
          else if (depth && '}])'.includes(ch)) depth--
          last = ch
        }
      } else if (ch === '{') depth++
      else if (tag) {
        if (ch === '"' || ch === "'") quote = ch
        if (ch === '>') tag = false
      } else if (ch === '<' && /^<\/?[A-Za-z][\w.:-]*(?:\s|\/?>|$)/.test(line.slice(i))) tag = true
      else if (ch === '`') {
        const end = line.indexOf('`', i + 1)
        if (end !== -1) i = end
      }
    }
    continuation = moduleLine && (last ? '=,:'.includes(last) : continuation && !line.trim())
  }
  return code
}
