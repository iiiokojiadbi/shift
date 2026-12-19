import './build-guide'
import './css-types'
import { $ } from 'bun'

// Pass each config as a project. Positional files restrict the check to those inputs.
const projects = new Bun.Glob('{core,adapters,workspace}/**/tsconfig.json')
for (const config of projects.scanSync('.')) {
  await $`bun check --no-script -i -p ${config}`
}
