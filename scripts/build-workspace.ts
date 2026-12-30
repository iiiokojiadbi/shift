import { execFileSync } from 'node:child_process'
import { sync } from './build-readers'

const web = JSON.parse(
  execFileSync(process.execPath, ['scripts/build-web.mjs'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }),
) as Record<string, string>
for (const [name, data] of Object.entries(web)) await sync(`workspace/${name}`, data)
