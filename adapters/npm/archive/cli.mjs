import { readFileSync } from 'node:fs'
import { archiveCall } from './archive.mjs'

try {
  const [path] = process.argv.slice(2)
  if (!path) throw new Error('usage: node cli.mjs <path-to-history.db>')
  const request = JSON.parse(readFileSync(0, 'utf8'))
  const result = await archiveCall(path, request)
  process.stdout.write(`${JSON.stringify(result)}\n`)
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
}
