// Preload only in the hook under test. Record attempts even when the caller handles a read error.
import fs from 'node:fs'
import promises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const reads = new Set()
const observer = {
  apply(fn, receiver, args) {
    const path = args[0]
    if (typeof path === 'string') reads.add(resolve(path))
    else if (path instanceof URL) reads.add(fileURLToPath(path))
    return Reflect.apply(fn, receiver, args)
  },
}
for (const name of ['readdir', 'opendir', 'readFile', 'open']) {
  promises[name] = new Proxy(promises[name], observer)
  fs[name] = new Proxy(fs[name], observer)
  fs[`${name}Sync`] = new Proxy(fs[`${name}Sync`], observer)
}
fs.createReadStream = new Proxy(fs.createReadStream, observer)
Bun.file = new Proxy(Bun.file, observer)
syncBuiltinESMExports()
process.on('exit', () => fs.writeFileSync(join(process.env.CODEX_HOME, 'reads.json'), JSON.stringify([...reads])))
