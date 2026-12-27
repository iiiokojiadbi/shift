import { expect, test } from 'bun:test'
import { wrap } from '../src/context/delivery'
import {
  countGrowth,
  FRESH_GAUGE,
  type GaugeKeeper,
  gaugeStatus,
  letGoGauge,
  offerHint,
  promptBudget,
  retainedReminder,
  takeHint,
} from '../src/context/hint'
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
      return { growth: history }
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

test('a restart before the save reminder preserves it and a restart after it does not repeat it', async () => {
  const limits = { window: 1_000_000, threshold: 1_000_000 }
  const early = keeper({ tokens: 640_000, ...limits }, {}, 20_000)
  early.kept.gauge = FRESH_GAUGE
  expect(await takeHint(early.port)).toBeNull()
  expect(early.kept.gauge?.hinted).toBeNull()
  const later = keeper({ tokens: 930_000, ...limits }, {}, 20_000)
  later.kept.gauge = await early.port.read()
  expect(await takeHint(later.port)).toContain('930K of 1000K used')
  later.kept.gauge = FRESH_GAUGE
  later.port.history = async () => ({ hinted: 930_000 })
  expect(await takeHint(later.port)).toBeNull()
  expect(later.kept.gauge?.hinted).toBe(930_000)
})

test('one target scales with the input budget, with no second deduction of the host reserve', async () => {
  for (const [window, threshold, inputBudget, preparation, target] of [
    [1_000_000, undefined, undefined, undefined, 920_000],
    [475_000, undefined, undefined, undefined, 427_000],
    [258_400, undefined, undefined, undefined, 210_400],
    [128_000, null, undefined, undefined, 102_400],
    [1_000_000, 690_000, undefined, undefined, 634_800],
    [262_144, 222_822, 229_376, 194_970, 194_970],
    [262_144, 222_822, 229_376, 210_000, 210_000],
    [262_144, 222_822, 229_376, 222_822, 204_996],
    [262_144, 222_822, 229_376, undefined, 204_996],
    [262_144, 222_822, 180_000, undefined, 204_996],
    [262_144, 250_000, undefined, undefined, 214_144],
    [262_144, undefined, 229_376, undefined, 183_501],
    [262_144, undefined, 222_822, 194_970, 178_258],
    [262_144, null, 229_376, 194_970, 214_144],
    [200_000, 160_000, undefined, undefined, 147_200],
    [200_000, 184_000, undefined, undefined, 160_000],
    [1_000_000, undefined, 900_000, 999_999, 828_000],
    [1_000_000, 900_000, 800_000, undefined, 828_000],
    [1_000_000, null, 800_000, undefined, 920_000],
  ] as const) {
    const reading: Reading = { tokens: 10_000, window, threshold, inputBudget, preparation }
    const { port } = keeper(reading)
    expect(await takeHint(port)).toBeNull()
    reading.tokens = target - 1
    expect(await takeHint(port)).toBeNull()
    reading.tokens = target
    expect(await takeHint(port)).toContain('save your working letter now')
    expect(await takeHint(port)).toBeNull()
  }
  expect(promptBudget(262_144, 32_768)).toBe(229_376)
  for (const invalid of [0, -1, 1.5, NaN, Infinity, 200_000, 210_000]) expect(promptBudget(200_000, invalid)).toBeUndefined()
})

test('a restart uses delivery evidence rather than the threshold of the new client', async () => {
  const early = keeper({ tokens: 150_000, window: 200_000, threshold: 160_000 }, {}, 20_000)
  early.kept.gauge = FRESH_GAUGE
  expect(await gaugeStatus(early.port)).toContain('Save reminder due at 147K')
  const text = await takeHint(early.port)
  expect(text).toContain('save your working letter now')
  const tagged = wrap({ kind: 'hint', body: text! })
  expect(retainedReminder(tagged)).toBe(150_000)
  expect(retainedReminder(text)).toBeUndefined()
  expect(retainedReminder(tagged.replace('save your working letter now', 'save later'))).toBeUndefined()
  expect(retainedReminder(wrap({ kind: 'hint', body: 'Shift hint: the history has grown by 12K.' }))).toBeUndefined()
  expect(retainedReminder(tagged.slice(0, -1))).toBeUndefined()
  const reading = { tokens: 850_000, window: 1_000_000, threshold: 1_000_000 }
  const late = keeper(reading, {}, 20_000)
  late.kept.gauge = FRESH_GAUGE
  late.port.history = async () => ({ hinted: 840_000 })
  expect(await gaugeStatus(late.port)).toContain('already given at 840K')
  reading.tokens = 920_000
  expect(await takeHint(late.port)).toBeNull()
})

test('a smaller limit cannot turn an earlier low start into a high start', async () => {
  const reading = { tokens: 150_000, window: 200_000, threshold: 192_000 }
  const { port, kept } = keeper(reading)
  expect(await takeHint(port)).toBeNull()
  expect(await gaugeStatus(port)).toContain('Save reminder at 160K')
  reading.tokens = 155_000
  reading.threshold = 160_000
  expect(await gaugeStatus(port)).toContain('Save reminder due at 147K')
  expect(await takeHint(port)).toContain('155K of 160K used')
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 150_000
  expect(await takeHint(port)).toBeNull()
  expect(kept.gauge?.hinted).toBeNull()
  expect(await gaugeStatus(port)).toContain('Save reminder at 155K')
  reading.tokens = 154_999
  expect(await takeHint(port)).toBeNull()
  reading.tokens++
  expect(await takeHint(port)).toContain('save your working letter now')
})

test('a high start uses the remaining room up to compaction, even when the window is larger', async () => {
  const reading = { tokens: 210_000, window: 262_144, threshold: 222_822 }
  const { port } = keeper(reading)
  expect(await takeHint(port)).toBeNull()
  expect(await gaugeStatus(port)).toContain('Save reminder at 216K')
  reading.tokens = 216_410
  expect(await takeHint(port)).toBeNull()
  reading.tokens++
  expect(await takeHint(port)).toContain('save your working letter now')
  expect(await takeHint(port)).toBeNull()
})

test('a saved high base without an initial reading flag keeps its growth allowance', async () => {
  for (const fromHistory of [true, false]) {
    const reading = { tokens: 221_000, window: 258_400, threshold: undefined }
    const { port, kept } = keeper(reading, {}, 220_000)
    kept.gauge = fromHistory ? FRESH_GAUGE : { ...letGoGauge(false), base: 220_000 }
    expect(await gaugeStatus(port)).toContain('Save reminder at 233K')
    expect(await takeHint(port)).toBeNull()
    reading.tokens = 232_920
    expect(await takeHint(port)).toContain('save your working letter now')
  }
})

test('a retained reminder survives rounding but a larger drop starts a new stretch', async () => {
  for (const tokens of [194_500, 194_499, 150_000]) {
    const reading = { tokens, window: 262_144, threshold: 222_822, preparation: 194_970 }
    const { port, kept } = keeper(reading)
    kept.gauge = FRESH_GAUGE
    port.history = async () => ({ hinted: 195_000 })
    expect((await gaugeStatus(port)).includes('already given')).toBe(tokens === 194_500)
    expect(await takeHint(port)).toBeNull()
    reading.tokens = 194_970
    expect((await takeHint(port)) !== null).toBe(tokens < 194_500)
  }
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
  const seen = keeper({ tokens: 960_000, window: 1_000_000, threshold: undefined }, {}, 20_000)
  seen.kept.gauge = blind.kept.gauge
  seen.port.history = async () => ({ hinted: 960_000 })
  expect(await takeHint(seen.port)).toBeNull()
  expect(seen.kept.gauge).toMatchObject({ base: 20_000, hinted: 960_000, whole: true })
})

test('an estimate offered with a prompt cannot displace a save reminder in a tool result', async () => {
  const reading: Reading = { tokens: 20_000, window: 1_000_000, threshold: undefined, progress: true }
  const { port, kept } = keeper(reading)
  await takeHint(port)
  expect(await gaugeStatus(port)).toContain('Save reminder at 920K.')
  reading.tokens = 600_000
  const offer = await offerHint(port)
  expect(offer?.text).toContain('Context estimate:')
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 950_000
  expect(await takeHint(port)).toContain('950K of 1000K')
  await offer?.take()
  expect(kept.gauge?.hinted).toBe(950_000)
  expect(kept.gauge?.progressAt).toBe(920_000)
  expect(await takeHint(port)).toBeNull()
})

test('context estimates are opt-in, coalesce jumps and never claim the save reminder', async () => {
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
  expect(await takeHint(port)).toContain('~360K tokens left')
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 570_000
  expect(await takeHint(port)).toContain('~330K tokens left')
  reading.tokens = 828_000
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
  const reading: Reading = { tokens: 181_000, window: 1_000_000, threshold: undefined, progress: true }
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

test('a lower threshold triggers a single reminder and a stale receipt cannot confirm a retry', async () => {
  const reading: Reading = { tokens: 10_000, window: 1_000_000, threshold: undefined }
  const { port, kept } = keeper(reading)
  await takeHint(port)
  reading.tokens = 640_000
  expect(await offerHint(port)).toBeNull()
  reading.threshold = 690_000
  const dropped = await offerHint(port)
  expect(dropped?.text).toContain('640K of 690K')
  expect(await takeHint(port)).toBeNull()
  const retry = await offerHint(port)
  expect(retry?.text).toContain('save your working letter now')
  await dropped?.cancel()
  await dropped?.take()
  expect(kept.gauge?.hinted).toBeNull()
  expect(await takeHint(port)).toBeNull()
  await retry?.take()
  expect(await takeHint(port)).toBeNull()
  expect(kept.gauge?.hinted).toBe(640_000)
})

test('cancelling a prompt returns its reserved recovery, estimate or reminder to tools', async () => {
  const reading: Reading = { tokens: 10_000, window: 1_000_000, threshold: undefined, progress: true }
  const { port, kept } = keeper(reading)
  kept.gauge = letGoGauge(true)
  for (const tokens of [10_000, 60_000, 600_000, 920_000]) {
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

test('an old prompt receipt cannot claim a reminder in a new stretch with the same base', async () => {
  const reading: Reading = { tokens: 920_000, window: 1_000_000, threshold: undefined, progress: true }
  const { port, kept } = keeper(reading)
  kept.gauge = { ...letGoGauge(false), base: 10_000 }
  const old = await offerHint(port)
  expect(old?.text).toContain('save your working letter now')
  expect(await takeHint(port)).toBeNull()
  kept.gauge = { ...letGoGauge(false), base: 10_000 }
  await old?.take()
  expect(await takeHint(port)).toContain('save your working letter now')
})

test('a reminder survives missing or disabled automation until history resets', async () => {
  const reading: Reading = { tokens: 520_000, window: 1_000_000, threshold: 690_000, progress: true }
  const { port, kept } = keeper(reading)
  await takeHint(port)
  reading.tokens = 634_800
  expect(await takeHint(port)).toContain('save your working letter now')
  reading.threshold = undefined
  reading.tokens = 650_000
  expect(await gaugeStatus(port)).toContain('Save reminder already given')
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 920_000
  expect(await takeHint(port)).toBeNull()
  reading.threshold = null
  expect(await gaugeStatus(port)).toContain('replacement is off')
  expect(await takeHint(port)).toBeNull()
  reading.tokens = 1_000
  await takeHint(port)
  expect(kept.gauge?.hinted).toBeNull()
  reading.tokens = 51_000
  expect(await takeHint(port)).toContain('left in the reported window')
  reading.tokens = 920_000
  expect(await takeHint(port)).toContain('replacement is off')
})

test('a checkpoint from the two-reminder client preserves only an actionable delivery', async () => {
  for (const milestone of ['soft', 'final']) {
    const reading = { tokens: 920_000, window: 1_000_000, threshold: undefined }
    const { port, kept } = keeper(reading)
    const checkpoint = { ...letGoGauge(false), base: 10_000, hinted: 600_000, milestone }
    kept.gauge = checkpoint
    expect((await gaugeStatus(port)).includes('already given')).toBe(milestone === 'final')
    expect((await takeHint(port)) !== null).toBe(milestone === 'soft')
    expect(await takeHint(port)).toBeNull()
    expect(kept.gauge).not.toHaveProperty('milestone')
  }
})
