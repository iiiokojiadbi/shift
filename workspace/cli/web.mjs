import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const web = '@iiiokojiadbi/shift-web'
const entry = 'workspace/server/lifecycle.mjs'

function outside(root, path) {
  const rel = relative(root, path)
  return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)
}

// Use the installed package as the anchor, never the caller's node_modules.
// A marketplace copy can also use the owner's global npm prefix.
function* installations(project) {
  if (process.env.SHIFT_WEB_ROOT) {
    if (!isAbsolute(process.env.SHIFT_WEB_ROOT)) throw Error('SHIFT_WEB_ROOT must be an absolute package directory.')
    yield process.env.SHIFT_WEB_ROOT
    return
  }
  const root = resolve(import.meta.dirname, '../..')
  if (basename(dirname(root)) === '@iiiokojiadbi') yield join(root, '../shift-web')
  const current = project && realpathSync(project)
  for (const bin of new Set((process.env.PATH || '').split(delimiter))) {
    if (!isAbsolute(bin) || (process.platform !== 'win32' && basename(bin) !== 'bin')) continue
    const candidate = process.platform === 'win32' ? join(bin, 'node_modules', web) : join(bin, '../lib/node_modules', web)
    if (!existsSync(candidate)) continue
    const installed = realpathSync(candidate)
    if (!current || outside(current, installed)) yield installed
  }
}

export async function findWeb(project) {
  const local = new URL('../server/lifecycle.mjs', import.meta.url)
  if (!process.env.SHIFT_WEB_ROOT && existsSync(new URL('../../scripts/build-workspace.ts', import.meta.url))) return import(local.href)
  for (const dir of installations(project)) {
    const manifest = join(dir, 'package.json')
    if (!existsSync(manifest)) continue
    const info = JSON.parse(readFileSync(manifest, 'utf8'))
    if (info.name !== web || info.shiftWebApi !== 1) throw Error('Incompatible Shift Web. Install a package supporting Shift Web API 1.')
    return import(pathToFileURL(join(dir, entry)).href)
  }
  throw Error(`Shift Web is not installed. Run npm install -g ${web} or set SHIFT_WEB_ROOT to its package directory.`)
}
