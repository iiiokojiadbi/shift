import { readFile } from 'node:fs/promises'
import { buffer } from 'node:stream/consumers'

export async function readInput(path) {
  if (path === '-' && process.stdin.isTTY) throw Error('Pipe input to stdin or supply a file path.')
  const bytes = path === '-' ? await buffer(process.stdin) : await readFile(path)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw Error(`Expected valid UTF-8 in ${path === '-' ? 'stdin' : path}.`)
  }
}
