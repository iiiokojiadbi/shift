import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { preprocessCSS, resolveConfig } from 'vite'

// Use the same CSS Modules exports as the browser build, including :global and composition.
const web = resolve(import.meta.dirname, '../workspace/web')
const output = resolve(web, '../.css-types')
const config = await resolveConfig({ configFile: false, publicDir: false, logLevel: 'error' }, 'build')
const generated = new Set<string>()
for (const name of new Bun.Glob('**/*.css').scanSync(web)) {
  const path = resolve(web, name)
  let declaration = 'export {}\n'
  if (name.endsWith('.module.css')) {
    const { modules } = await preprocessCSS(await Bun.file(path).text(), path, config)
    if (!modules) throw Error(`Missing CSS module exports for ${name}`)
    const fields = Object.keys(modules)
      .sort()
      .map(key => `  readonly ${JSON.stringify(key)}: string`)
    declaration = `declare const classes: {\n${fields.join('\n')}\n}\nexport default classes\n`
  }
  const target = resolve(output, name.replace(/\.css$/, '.d.css.ts'))
  generated.add(target)
  const previous = Bun.file(target)
  if (!(await previous.exists()) || (await previous.text()) !== declaration) await Bun.write(target, declaration)
}

// A deleted module must stop resolving on the next incremental check.
for (const name of new Bun.Glob('**/*.d.css.ts').scanSync(output)) {
  const target = resolve(output, name)
  if (!generated.has(target)) await rm(target)
}
