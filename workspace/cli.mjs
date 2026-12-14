#!/usr/bin/env -S bun --no-env-file --no-install --config=/dev/null
import { execute } from './cli/commands.mjs'

try {
  const text = await execute()
  if (text !== undefined) console.log(text)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
