import { readFileSync } from 'node:fs'
import { archiveCall } from './archive.mjs'

try {
  const [path] = process.argv.slice(2)
  if (!path) throw new Error('usage: bun cli.mjs <path-to-history.db>')
  const request = JSON.parse(readFileSync(0, 'utf8'))
  const result = await archiveCall(path, request)
  process.stdout.write(`${JSON.stringify(result)}\n`)
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  if (['ANNOTATION_REJECTED', 'ANNOTATION_CONFLICT', 'HINT_CONFLICT'].includes(error.code)) {
    // Nonzero for older clients too. Only these guards reject before publication.
    process.stdout.write(JSON.stringify({ rejected: error.code, message: error.message }) + '\n')
    process.exitCode = 3
  } else process.exitCode = 1
}
