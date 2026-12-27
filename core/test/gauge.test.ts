import { expect, test } from 'bun:test'
import { countGrowth, FRESH_GAUGE, type GaugeKeeper, gaugeStatus, lastStep, letGoGauge, offerHint, takeHint } from '../src/context/hint'
import { renderAbout, shiftFill } from '../src/shift/about'
import type { Gauge, Reading } from '../src/types'

// A keeper over a variable, with a history and a base as a fresh process would find them.
function keeper(reading: Reading, history: Record<string, number> = {}, base: number | null = null) {
  const kept: { gauge: Gauge | null; restores: number } = { gauge: null, restores: 0 }
  const port: GaugeKeeper = {
    read: async () => kept.gauge,
    update: async change => {
      kept.gauge = change(kept.gauge ?? letGoGauge(false))
    },
    history: async () => {
      kept.restores++
      return history
    },
    base: async () => base,
    reading: async () => reading,
  }

  return { port, kept }
}

test('a fresh process restores once: the base of this session, the history plus what it counted meanwhile', async () => {
  const { port, kept } = keeper({ tokens: 150_000, window: 200_000, threshold: 180_000 }, { 'your responses': 400 }, 40_000)
  kept.gauge = { base: null, hinted: null, unassisted: false, growth: { Bash: 100 }, whole: false }
  await countGrowth(port, 'Bash', 50)
  expect(kept.gauge).toMatchObject({ base: 40_000, whole: true, growth: { 'your responses': 400, Bash: 150 } })
  expect(await gaugeStatus(port)).toContain('Since the last shift: +110K.')
  expect(kept.restores).toBe(1)
})

test('a restart does not repeat a hint already given; the next step still hints', async () => {
  const limits = { window: 1_000_000, threshold: 1_000_000 }
  const soft = keeper({ tokens: 640_000, ...limits }, {}, 20_000)
  soft.kept.gauge = FRESH_GAUGE
  expect(await takeHint(soft.port)).toBeNull()
  expect(soft.kept.gauge?.hinted).toBe(600_000)
  const later = keeper({ tokens: 850_000, ...limits }, {}, 20_000)
  later.kept.gauge = await soft.port.read()
  expect(await takeHint(later.port)).toContain('850K of 1000K used')

  const final = keeper({ tokens: 850_000, ...limits }, {}, 20_000)
  final.kept.gauge = FRESH_GAUGE
  expect(await takeHint(final.port)).toBeNull()
  expect(final.kept.gauge?.hinted).toBe(850_000)
})

test('a restart before the first step leaves no hint behind it', () => {
  const reading = { tokens: 90_000, window: 200_000, threshold: undefined }
  expect(lastStep(20_000, reading)).toBeNull()
  expect(lastStep(null, reading)).toBeNull()
  expect(lastStep(20_000, { ...reading, tokens: undefined })).toBeNull()
})

test('after a let-go the count is whole from its start; one the agent did not ask for is told at its next look', async () => {
  const { port, kept } = keeper({ tokens: 20_000, window: 200_000, threshold: undefined })
  kept.gauge = letGoGauge(true)
  expect(await takeHint(port)).toContain('The host replaced the history')
  expect(kept.gauge).toMatchObject({ base: 20_000, unassisted: false })
  expect(await takeHint(port)).toBeNull()
  expect(kept.restores).toBe(0)
})

test('a confirmed reset can warn before usage is known, retry a dropped prompt and start counting later', async () => {
  const reading: Reading = { tokens: undefined, window: 500_000, threshold: undefined }
  const { port, kept } = keeper(reading)
  kept.gauge = letGoGauge(true)
  expect((await offerHint(port))?.text).toContain('The host replaced the history')
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 45_000
  expect(await takeHint(port)).toBeNull()
  const retry = await offerHint(port)
  expect(retry?.text).toContain('The host replaced the history')
  await retry?.take()
  expect(kept.gauge).toMatchObject({ base: 45_000, unassisted: false })
  expect(await offerHint(port)).toBeNull()
  expect(await takeHint(port)).toBeNull()
})

test('an older receipt cannot acknowledge another automatic reset before its first reading', async () => {
  const { port, kept } = keeper({ tokens: undefined, window: 500_000, threshold: undefined })
  kept.gauge = letGoGauge(true)
  const first = await offerHint(port)
  kept.gauge = letGoGauge(true)
  await first?.take()
  expect(kept.gauge.unassisted).toBe(true)
  const second = await offerHint(port)
  await first?.take()
  expect(await offerHint(port)).toMatchObject({ text: second?.text })
})

test('a fresh process restores only once a reading is there; the hint given before is not repeated then', async () => {
  const blind = keeper({ tokens: undefined, window: 1_000_000, threshold: undefined }, {}, 20_000)
  blind.kept.gauge = FRESH_GAUGE
  await countGrowth(blind.port, 'Bash', 50)
  expect(blind.kept.gauge?.whole).toBe(false)
  const seen = keeper({ tokens: 860_000, window: 1_000_000, threshold: undefined }, {}, 20_000)
  seen.kept.gauge = blind.kept.gauge
  expect(await takeHint(seen.port)).toBeNull()
  expect(seen.kept.gauge).toMatchObject({ base: 20_000, hinted: 860_000, whole: true })
})

test('the status names no soft hint the rule would hold back', async () => {
  const { port, kept } = keeper({ tokens: 750_000, window: 1_000_000, threshold: undefined })
  kept.gauge = { ...FRESH_GAUGE, base: 20_000, whole: true }
  expect(await gaugeStatus(port)).toContain('Hints: no soft hint before the final; final at 840K.')
})

test('a hint offered with a prompt never takes the count back below a hint given since', async () => {
  const at = (tokens: number) => keeper({ tokens, window: 1_000_000, threshold: undefined })
  const offered = at(600_000)
  offered.kept.gauge = { ...FRESH_GAUGE, base: 20_000, whole: true }
  const hint = await offerHint(offered.port)
  expect(hint?.text).toContain('grown by')
  expect(await takeHint(offered.port)).toBeNull()
  const later = at(900_000)
  later.kept.gauge = offered.kept.gauge
  expect(await takeHint(later.port)).toContain('900K of 1000K')
  offered.kept.gauge = later.kept.gauge
  await hint?.take()
  expect(offered.kept.gauge?.hinted).toBe(900_000)
})

test('context estimates are opt-in, coalesce jumps and never claim either shift reminder', async () => {
  const reading: Reading = { tokens: 20_000, window: 1_000_000, threshold: 900_000 }
  const { port, kept } = keeper(reading)
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 70_000
  expect(await takeHint(port)).toBeNull()
  reading.progress = true
  expect(await takeHint(port)).toContain('~830K tokens left')
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 225_000
  expect(await takeHint(port)).toContain('~675K tokens left')
  expect(await takeHint(port)).toBeNull()
  expect(kept.gauge?.hinted).toBeNull()
  reading.tokens = 540_000
  expect(await takeHint(port)).toContain('grown by')
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 570_000
  expect(await takeHint(port)).toContain('~330K tokens left')
  reading.tokens = 760_000
  expect(await takeHint(port)).toContain('save your working letter now')
  reading.tokens = 830_000
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 10_000
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 59_999
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 60_000
  expect(await takeHint(port)).toContain('~840K tokens left')
})

test('context estimates resume from the latest crossing and a dropped prompt does not claim one', async () => {
  const reading: Reading = { tokens: 181_000, window: 1_000_000, threshold: undefined, progress: true, softHints: false }
  const { port, kept } = keeper(reading, {}, 20_000)
  kept.gauge = FRESH_GAUGE
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 220_000
  const offer = await offerHint(port)
  expect(offer?.text).toContain('~780K tokens left')
  expect((await offerHint(port))?.text).toBe(offer?.text)
  reading.tokens = 620_000
  expect(await takeHint(port)).toContain('~380K tokens left')
  await offer?.take()
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 670_000
  await (await offerHint(port))?.take()
  expect(await takeHint(port)).toBeNull()
  kept.gauge = letGoGauge(false)
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 720_000
  expect(await takeHint(port)).toContain('~280K tokens left')
})

test('restart restores the exact base across a progress boundary', async () => {
  const about = renderAbout({ about: 'a', sessionId: 's', at: 0, after: 'wait', result: 'shifted', tokensAfter: 20_600 })
  const reading: Reading = { tokens: 70_700, window: 500_000, threshold: undefined, progress: true }
  const { port, kept } = keeper(reading, {}, shiftFill(about, 's'))
  kept.gauge = FRESH_GAUGE
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 71_000
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 120_600
  expect(await takeHint(port)).toContain('Context estimate:')
})

test('a lower threshold after a soft hint still triggers a final, including after a dropped offer', async () => {
  const reading: Reading = { tokens: 10_000, window: 1_000_000, threshold: undefined }
  const { port, kept } = keeper(reading)
  await takeHint(port)
  reading.tokens = 600_000
  const soft = await offerHint(port)
  expect(soft?.text).toContain('grown by')
  reading.threshold = 690_000
  reading.tokens = 601_000
  await soft?.take()
  expect(kept.gauge?.milestone).toBe('soft')
  const dropped = await offerHint(port)
  expect(dropped?.text).toContain('601K of 690K')
  expect(await takeHint(port)).toBeNull()
  const retry = await offerHint(port)
  expect(retry?.text).toContain('save your working letter now')
  await dropped?.cancel()
  await dropped?.take()
  expect(kept.gauge?.milestone).toBe('soft')
  expect(await takeHint(port)).toBeNull()
  await retry?.take()
  expect(await takeHint(port)).toBeNull()
  expect(kept.gauge?.milestone).toBe('final')
})

test('cancelling a prompt returns its reserved recovery, estimate or reminder to tools', async () => {
  const reading: Reading = { tokens: 10_000, window: 1_000_000, threshold: undefined, progress: true }
  const { port, kept } = keeper(reading)
  kept.gauge = letGoGauge(true)
  for (const tokens of [10_000, 60_000, 600_000, 840_000]) {
    reading.tokens = tokens
    const prompt = await offerHint(port)
    if (!prompt) throw Error('Expected a reserved hint')
    expect(await takeHint(port)).toBeNull()
    await prompt.cancel()
    expect(await takeHint(port)).toBe(prompt.text)
    await prompt.take()
    expect(await takeHint(port)).toBeNull()
  }
})

test('an old prompt receipt cannot claim a final in a new stretch with the same base', async () => {
  const reading: Reading = { tokens: 840_000, window: 1_000_000, threshold: undefined, progress: true }
  const { port, kept } = keeper(reading)
  kept.gauge = { ...letGoGauge(false), base: 10_000 }
  const old = await offerHint(port)
  expect(old?.text).toContain('save your working letter now')
  expect(await takeHint(port)).toBeNull()
  kept.gauge = { ...letGoGauge(false), base: 10_000 }
  await old?.take()
  expect(await takeHint(port)).toContain('save your working letter now')
})

test('a final survives missing or disabled automation, but a new stretch resets both milestones', async () => {
  const reading: Reading = { tokens: 520_000, window: 1_000_000, threshold: 690_000, progress: true }
  const { port, kept } = keeper(reading)
  await takeHint(port)
  reading.tokens = 579_600
  expect(await takeHint(port)).toContain('save your working letter now')
  reading.threshold = undefined
  reading.tokens = 650_000
  expect(await gaugeStatus(port)).toContain('Final reminder already given')
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 840_000
  expect(await takeHint(port)).toBeNull()
  reading.threshold = null
  expect(await gaugeStatus(port)).toContain('replacement is off')
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 1_000
  await takeHint(port)
  expect(kept.gauge?.milestone).toBeUndefined()
  reading.tokens = 51_000
  expect(await takeHint(port)).toContain('left in the reported window')
  reading.tokens = 840_000
  expect(await takeHint(port)).toContain('replacement is off')
})

test('a delivered soft reminder retains its identity when status runs before a threshold change', async () => {
  const reading: Reading = { tokens: 600_000, window: 1_000_000, threshold: undefined }
  const { port, kept } = keeper(reading)
  kept.gauge = { ...letGoGauge(false), base: 10_000, hinted: 600_000, milestone: 'soft' }
  await gaugeStatus(port)
  reading.threshold = 690_000
  expect(await takeHint(port)).toContain('save your working letter now')
  reading.threshold = undefined
  reading.tokens = 840_000
  expect(await takeHint(port)).toBeNull()
})
