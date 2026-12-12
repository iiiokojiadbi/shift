/** @param {string} text */
export function criteria(text) {
  return text
    .split(/\r?\n/)
    .map((line, index) => {
      const match = /^(\s*(?:[-*] )?)(?:\[([xX ])\]\s*)?([\s\S]*)$/.exec(line)
      return { index, prefix: match[1] ?? '', done: match[2]?.toLowerCase() === 'x', text: match[3] ?? '' }
    })
    .filter(item => item.text.trim())
}
