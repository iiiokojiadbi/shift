import { setTimeout as delay } from 'node:timers/promises'
import { sync } from './backup.mjs'

await delay(450)
await sync(process.argv[2], { automatic: true, scheduled: true })
