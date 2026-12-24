import { contextBody, type Fields, fields } from '../protocol'

// The server can turn each untrusted entry into a tool result and shorten its
// middle. Stay below the default 12,000-byte cut even for multibyte text.
const partBytes = 8192

function split(bytes: Buffer) {
  const parts: string[] = []
  let start = 0
  while (bytes.length - start > partBytes) {
    let end = start + partBytes
    const line = bytes.subarray(start, end).lastIndexOf(10)
    if (line >= 0) end = start + line + 1
    else while ((bytes[end]! & 0xc0) === 0x80) end--
    parts.push(bytes.toString('utf8', start, end))
    start = end
  }
  parts.push(bytes.toString('utf8', start))
  return parts
}

// Keep untrusted context in the agent namespace, outside the active client
// inputs that the server carries across a history replacement.
export function contextItems(text: string) {
  const bytes = Buffer.from(text)
  if (bytes.length <= partBytes) return
  const parts = split(bytes)
  return parts.map((output, i) => ({
    type: 'function_call_output',
    namespace: 'agent',
    name: `shift_${i + 1}_of_${parts.length}`,
    output,
  }))
}

function entry(item: Fields, main: boolean) {
  if (main && item.type === 'function_call_output' && item.namespace === 'agent' && typeof item.output === 'string')
    return { key: item.name, text: item.output }
  if (item.type !== 'message' || item.role !== 'user' || !Array.isArray(item.content)) return
  const part = fields(item.content[0])
  if (part.type !== 'input_text' || typeof part.text !== 'string') return
  const body = contextBody(part.text)
  if (body !== part.text) return { key: 'shift', text: body }
  // Older servers could wrap a turn's untrusted value without line breaks.
  if (main && part.text.startsWith('<external_shift>') && part.text.endsWith('</external_shift>'))
    return {
      key: 'shift',
      text: part.text.slice('<external_shift>'.length, -'</external_shift>'.length),
    }
}

// A receipt covers the original text, never an individual transport entry.
// Keep the first offset so a later part cannot acknowledge an earlier offer.
export function contextReader(main: boolean) {
  let pending: { offset: number; count: number; parts: string[] } | undefined
  return (item: Fields, offset: number) => {
    const part = entry(item, main)
    if (!part) {
      pending = undefined
      return
    }
    if (part.key === 'shift') {
      pending = undefined
      return { offset, text: part.text }
    }
    const match = typeof part.key === 'string' && /^shift_(\d+)_of_(\d+)$/.exec(part.key)
    if (!match) {
      pending = undefined
      return
    }
    const index = Number(match[1])
    const count = Number(match[2])
    if (index === 1) pending = { offset, count, parts: [] }
    if (!pending || pending.count !== count || pending.parts.length + 1 !== index) {
      pending = undefined
      return
    }
    pending.parts.push(part.text)
    if (index !== count) return
    const result = { offset: pending.offset, text: pending.parts.join('') }
    pending = undefined
    return result
  }
}
