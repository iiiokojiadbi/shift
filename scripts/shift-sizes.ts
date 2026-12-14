import { resolve } from 'node:path'
import { projectAt } from '../adapters/npm/store'
import { sizeReport } from '../core/src/sizes'

const root = resolve(process.argv[2] ?? '.')
console.log(await sizeReport(await projectAt(root), { details: true }))
