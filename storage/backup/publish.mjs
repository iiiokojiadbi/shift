import { setTimeout as delay } from 'node:timers/promises'
import { sync } from './operations.mjs'

await delay(450)
await sync(process.argv[2], { automatic: true, scheduled: true })
