import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFixture } from '../../../core/test/project-fixture.ts'
import { freshWorkspace, test } from './fixture.mjs'

function historyRows(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: 's-' + (i + 1).toString(16).padStart(16, '0'),
    about: 'Letter ' + (i + 1) + '. ' + 'A longer piece of text. '.repeat(i % 9),
  }))
}

const visible = async node => {
  await node.waitFor()
  await node.page().waitForFunction(
    el => {
      const box = el.getBoundingClientRect()
      return box.top >= 0 && box.bottom <= innerHeight + 1
    },
    await node.elementHandle(),
  )
}

test('holding a canvas row pans both axes without opening it or changing tools', async () => {
  const { page, url } = await freshWorkspace()
  await page.route('**/history', route => route.fulfill({ json: historyRows(100) }))
  await page.route('**/history?*', route => route.fulfill({ json: { letter: 'Selected letter', caseIds: [] } }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(url)
  const canvas = page.locator('[data-mode=overview]')
  const viewport = canvas.locator('[data-row-scroll]').first()
  const row = canvas.getByText('s-64', { exact: true })
  await row.hover()
  const start = await row.boundingBox()
  const offset = () => viewport.evaluate(el => [el.scrollLeft, el.scrollTop])
  const [left, top] = await offset()
  await page.mouse.down()
  assert.equal(await viewport.getAttribute('data-moving'), null)
  await canvas.locator('[data-moving]').waitFor()
  assert.deepEqual(await offset(), [left, top])
  await page.mouse.move(start.x - 80, start.y - 90, { steps: 4 })
  const [x, y] = await offset()
  assert.ok(x >= left + 70 && y >= top + 80)
  await page.mouse.up()
  await canvas.locator('[data-moving]').waitFor({ state: 'detached' })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.deepEqual(await offset(), [x, y])
  // A locator click would scroll the sticky heading into view before pressing it.
  const map = await canvas.locator('[data-page=map]').boundingBox()
  await page.mouse.click(map.x + map.width / 2, map.y + map.height / 2)
  await page.locator('#back-to-canvas').click()
  await page.waitForFunction(top => document.querySelector('[data-mode=overview] [data-row-scroll]')?.scrollTop === top, y)
  assert.deepEqual(await offset(), [x, y])
  await canvas.getByRole('button', { name: 'Вернуть полотно в центр' }).click()
  await row.click()
  await page.locator('[data-preview]').getByText('Selected letter').waitFor()
})

test('dragging a row starts on movement and small pointer jitter still clicks', async () => {
  const { page, url } = await freshWorkspace()
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'))
  await page.route('**/history', route => route.fulfill({ json: historyRows(20) }))
  await page.route('**/history?*', route => route.fulfill({ json: { letter: 'Opened by click', caseIds: [] } }))
  await page.goto(url)
  const canvas = page.locator('[data-mode=overview]')
  const viewport = canvas.locator('[data-row-scroll]').first()
  const row = canvas.locator('[data-column=shifts] [data-index="0"] button')
  const box = await row.boundingBox()
  const x = Math.round(box.x + box.width / 2)
  const y = Math.round(box.y + box.height / 2)
  const offset = () => viewport.evaluate(el => [el.scrollLeft, el.scrollTop])
  const [left, top] = await offset()
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 2, y - 1)
  assert.deepEqual(await offset(), [left, top])
  // The hold timer cannot run until we advance the clock.
  await page.mouse.move(x - 4, y - 3)
  assert.deepEqual(await offset(), [left + 4, top + 3])
  await page.clock.runFor(400)
  await page.mouse.move(x - 12, y - 10)
  assert.deepEqual(await offset(), [left + 12, top + 10])
  await page.mouse.up()
  assert.ok(await canvas.isVisible())
  await page.mouse.down()
  await page.mouse.move(x - 11, y - 8)
  await page.mouse.up()
  await page.clock.resume()
  await page.locator('[data-preview]').getByText('Opened by click').waitFor()
})

test('a stationary hold on an overview action consumes only that press', async () => {
  const { page, url } = await freshWorkspace()
  await page.goto(url)
  const canvas = page.locator('[data-mode=overview]')
  const open = canvas.locator('[data-page=map]')
  await open.hover()
  await page.mouse.down()
  await canvas.locator('[data-moving]').waitFor()
  await page.mouse.up()
  await page.mouse.move(50, 300)
  assert.ok(await canvas.isVisible())
  assert.equal(await canvas.locator('[data-moving]').count(), 0)
  await open.press('Enter')
  await page.locator('[data-page=map][aria-current=true]').waitFor()
})

test('the arrows reach a clipped edge column and step away from a restored edge', async () => {
  const { page, url } = await freshWorkspace()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 760, height: 720 })
  await page.goto(url)
  const canvas = page.locator('[data-mode=overview]')
  const viewport = canvas.locator('[data-row-scroll]').first()
  const previous = canvas.getByRole('button', { name: 'Предыдущий раздел' })
  const next = canvas.getByRole('button', { name: 'Следующий раздел' })
  for (const arrow of [previous, next]) {
    await viewport.evaluate((el, left) => {
      el.scrollLeft = left ? 150 : el.scrollWidth - el.clientWidth - 150
    }, arrow === previous)
    await arrow.click()
    await page.waitForFunction(node => node.disabled, await arrow.elementHandle())
    assert.ok(
      await viewport.evaluate(
        (el, left) => Math.abs(el.scrollLeft - (left ? 0 : el.scrollWidth - el.clientWidth)) <= 1,
        arrow === previous,
      ),
    )
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  for (let i = 0; i < 4; i++) await canvas.getByRole('button', { name: 'Приблизить' }).click()
  await viewport.evaluate(el => {
    el.scrollLeft = el.scrollWidth
  })
  await canvas.locator('[data-page=decisions]').click()
  await page.locator('#back-to-canvas').click()
  await next.waitFor()
  assert.ok(await next.isDisabled())
  const right = await viewport.evaluate(el => el.scrollLeft)
  await previous.click()
  assert.ok((await viewport.evaluate(el => el.scrollLeft)) < right)
})

test('a cancelled press releases the canvas before and after the hand appears', async () => {
  const { page, url } = await freshWorkspace()
  await page.setViewportSize({ width: 760, height: 620 })
  await page.goto(url)
  const canvas = page.locator('[data-mode=overview]')
  const heading = canvas.locator('[data-column=shifts] h2 button')
  for (const phase of ['holding', 'moving']) {
    await heading.hover()
    await page.mouse.down()
    await canvas.locator('[data-' + phase + ']').waitFor()
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await page.mouse.up()
    assert.equal(await canvas.locator('[data-holding], [data-moving]').count(), 0)
    assert.ok(await canvas.isVisible())
  }
  await heading.click()
  await page.locator('[data-tab=shifts][aria-selected=true]').waitFor()
})

test('large columns share a viewport, end at the last letter and restore a selection outside the first screen', async () => {
  const { page, url } = await freshWorkspace()
  const rows = historyRows(2000)
  const reads = []
  await page.route('**/history', route => route.fulfill({ json: rows }))
  await page.route('**/history?*', route => {
    const id = new URL(route.request().url()).searchParams.get('id')
    reads.push(id)
    return route.fulfill({ json: { id, letter: 'Saved ' + id, about: '---\nafter: native\n---', caseIds: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(url)
  const timeline = page.locator('[data-column=shifts]')
  const viewport = page.locator('[data-mode=overview] [data-row-scroll]').first()
  await timeline.getByText('s-7d0', { exact: true }).waitFor()
  assert.deepEqual(reads, [])
  assert.ok((await timeline.locator('strong').count()) < 40)
  assert.equal(await timeline.locator('h2 + span').innerText(), '2000')
  const first = timeline.locator('button').filter({ hasText: 'Letter 2000.' })
  await first.focus()
  for (let i = 0; i < 21; i++) await page.keyboard.press('Tab')
  assert.match(await page.locator(':focus').innerText(), /Letter 1979\./)
  await viewport.evaluate(el => {
    el.scrollTop = 0
  })
  await first.waitFor()
  await viewport.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await viewport.evaluate(el => el.scrollTop), 0)
  assert.match(await page.locator(':focus').innerText(), /Letter 1979\./)
  await page.keyboard.press('Tab')
  assert.match(await page.locator(':focus').innerText(), /Letter 1978\./)
  await page.getByRole('button', { name: 'Приблизить' }).click()
  await viewport.evaluate(node => {
    node.scrollTop = node.scrollHeight
  })
  const last = timeline.getByText('s-1', { exact: true })
  await visible(last)
  const end = await last.boundingBox()
  const dock = await page.getByRole('toolbar').boundingBox()
  assert.ok(end.y + end.height <= dock.y)
  await last.click()
  const choices = page.locator('[data-list-items=shifts]')
  const selected = choices.locator('button[aria-current=true]')
  await visible(selected)
  assert.match(await selected.innerText(), /Letter 1\./)
  assert.ok((await choices.locator('button').count()) < 45)
  await page.locator('[data-preview] article').waitFor()
  assert.deepEqual(reads, [rows[0].id])
  await page.keyboard.press('Escape')
  await visible(last)
  await page.getByRole('searchbox').fill('Letter 1001.')
  await timeline.getByText('s-3e9', { exact: true }).waitFor()
  assert.equal(await timeline.locator('strong').count(), 1)
  await page.getByRole('searchbox').fill('')
  await timeline.getByText('s-7d0', { exact: true }).waitFor()
  assert.ok((await timeline.locator('strong').count()) < 40)
})

test('a large board switches from independent columns to a single phone scroll and still reaches the final card', async () => {
  const { page, url } = await freshWorkspace()
  const cases = Array.from({ length: 3000 }, (_, i) => ({
    id: 'CASE-' + (i + 1),
    title: 'Card ' + (i + 1) + '. ' + 'details '.repeat(i % 8),
    revision: 1,
    status: i < 1200 ? 'To Do' : 'Done',
  }))
  await page.route('**/cases?view=board', route => route.fulfill({ json: cases }))
  await page.goto(url)
  await page.locator('[data-column=cases] h2 button').click()
  const board = page.locator('.board')
  const cards = board.locator('[data-status=Done] .cards')
  const last = cards.locator('button').filter({ hasText: 'Card 3000.' })
  await cards.locator('.card').first().waitFor()
  assert.ok((await board.locator('.card').count()) < 65)
  await cards.evaluate(el => {
    el.scrollTop = el.scrollHeight
  })
  await visible(last)
  assert.equal(await board.locator('[data-status="To Do"] .cards').evaluate(el => el.scrollTop), 0)
  await page.setViewportSize({ width: 390, height: 800 })
  const mobile = page.locator('[data-section=cases] > [data-row-scroll]')
  await page.waitForFunction(() => document.querySelector('.board').scrollHeight > 100000)
  await mobile.evaluate(el => {
    el.scrollTop = el.scrollHeight
  })
  await visible(last)
  assert.ok((await board.locator('.card').count()) < 65)
  await page.getByRole('searchbox').fill('Card 1456.')
  await board.getByText(/Card 1456\./).waitFor()
  assert.equal(await board.locator('.card').count(), 1)
})

test('a horizontal scroll and distant tab press never leave the track empty or fetch skipped previews', async () => {
  const { page, url, cwd } = await freshWorkspace()
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version=4\n[docs]\nsources=["guide.md"]')
  await writeFixture(join(cwd, 'guide.md'), '# Guide')
  await writeFixture(join(cwd, '.shift/annotations/1.md'), '# Note\n\nText')
  await writeFixture(join(cwd, '.shift/decisions'), '## Rules\n- Saved\n  Permanent')
  await page.route('**/history', route => route.fulfill({ json: historyRows(1) }))
  await page.route('**/history?*', route => route.fulfill({ json: { letter: 'Letter text', caseIds: [] } }))
  const docs = []
  page.on('request', r => {
    if (r.url().includes('/document?')) docs.push(r.url())
  })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto(url)
  const toolbar = page.getByRole('toolbar')
  await toolbar.getByRole('button').first().press('ArrowRight')
  assert.equal(await toolbar.locator(':focus').getAttribute('aria-label'), 'Перемещать полотно')
  await page.locator('[data-column=files] h2 button').click()
  await page.locator('[data-preview] article').waitFor()
  await page.evaluate(() => {
    const track = document.querySelector('[data-section]').parentElement
    window.blanks = []
    function sample() {
      const area = track.getBoundingClientRect()
      if (
        ![...track.children].some(element => {
          const rect = element.getBoundingClientRect()
          return !!element.firstElementChild && rect.right > area.left + 1 && rect.left < area.right - 1
        })
      )
        window.blanks.push(track.scrollLeft)
      window.next = requestAnimationFrame(sample)
    }
    sample()
    track.scrollBy({ left: track.clientWidth, behavior: 'smooth' })
  })
  await page.locator('[data-tab=shifts][aria-selected=true]').waitFor()
  await page.locator('[data-preview] article').getByText('Letter text').waitFor()
  await page.locator('[data-tab=decisions]').click()
  await page.locator('[data-section=decisions] [data-preview]').waitFor()
  const blanks = await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter(a => a.effect?.target?.closest('[data-section]'))
        .map(a => a.finished.catch(() => {})),
    )
    await new Promise(requestAnimationFrame)
    cancelAnimationFrame(window.next)
    return window.blanks
  })
  assert.deepEqual(blanks, [])
  assert.equal(docs.length, 1)
  await page.locator('[data-tab=decisions]').click()
  await page.locator('[data-mode=overview]').waitFor()
})

test('zoom and a return from a full letter reuse measurements of earlier rows', async () => {
  const { page, url } = await freshWorkspace()
  const rows = historyRows(500).map((row, i) => ({ ...row, about: 'Message ' + (i + 1) }))
  await page.route('**/history', route => route.fulfill({ json: rows }))
  await page.route('**/history?*', route =>
    route.fulfill({
      json: {
        id: new URL(route.request().url()).searchParams.get('id'),
        about: '---\nafter: native\n---',
        state: 'complete',
        letter: 'Full text',
        caseIds: [],
      },
    }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(url)
  const timeline = page.locator('[data-column=shifts]')
  const first = timeline.locator('button').filter({ hasText: 'Message 500' })
  await first.focus()
  for (let i = 0; i < 85; i++) await page.keyboard.press('Tab')
  assert.match(await page.locator(':focus').innerText(), /Message 415/)
  const key = await timeline.evaluate(node => {
    const mid = node.getBoundingClientRect().left + node.clientWidth / 2
    return document.elementFromPoint(mid, 420).closest('button').querySelector('strong').innerText
  })
  const anchor = timeline.getByText(key, { exact: true })
  const original = await anchor.boundingBox()
  await page.getByRole('button', { name: 'Приблизить' }).click()
  await page.getByText('120%', { exact: true }).waitFor()
  await visible(anchor)
  const zoomed = await anchor.boundingBox()
  assert.ok(Math.abs((zoomed.y - 70) / 1.2 - (original.y - 70)) < 30, JSON.stringify([original, zoomed]))
  await page.getByRole('button', { name: 'Вернуть исходный масштаб' }).click()
  await anchor.click()
  await page.getByRole('button', { name: 'Открыть полностью' }).click()
  await page.locator('.detail-nav .back').click()
  await visible(anchor)
  assert.ok(Math.abs((await anchor.boundingBox()).y - original.y) < 30)
})

test('polling across the windowing threshold preserves the focused board card', async () => {
  const { page, url } = await freshWorkspace()
  let rows = Array.from({ length: 51 }, (_, i) => ({ id: 'CASE-' + (i + 1), revision: 1, title: 'Card ' + i, status: 'To Do' }))
  await page.route('**/cases?view=board', route => route.fulfill({ json: rows }))
  await page.goto(url)
  await page.locator('[data-column=cases] h2 button').click()
  const column = page.locator('[data-status="To Do"]')
  const first = column.locator('.card').first()
  await first.focus()
  const handle = await first.elementHandle()
  for (const status of ['Done', 'To Do']) {
    rows = rows.map((row, i) => (i === 50 ? { ...row, status, revision: row.revision + 1 } : row))
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await column.getByText(status === 'Done' ? '50' : '51', { exact: true }).waitFor()
    assert.ok(await handle.evaluate(el => el === document.activeElement))
  }
  await page.keyboard.press('Escape')
  await page.locator('[data-mode=overview]').waitFor()
})

test('a late long timeline does not follow the bottom of an unrelated column', async () => {
  const { page, url, cwd } = await freshWorkspace()
  const names = Array.from({ length: 30 }, (_, i) => 'guide-' + (i + 1) + '.md')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version=4\n[docs]\nsources=' + JSON.stringify(names))
  for (const file of names) await writeFixture(join(cwd, file), '# Guide')
  const delay = Promise.withResolvers()
  await page.route('**/history', route => delay.resolve(route))
  await page.goto(url)
  const viewport = page.locator('[data-mode=overview] [data-row-scroll]').first()
  const end = page.locator('[data-column=files] strong').last()
  await end.waitFor()
  const top = await viewport.evaluate(async el => {
    const scrolled = new Promise(r => el.addEventListener('scroll', r, { once: true }))
    el.scrollTop = el.scrollHeight
    await scrolled
    return el.scrollTop
  })
  assert.ok(top > 500)
  await (await delay.promise).fulfill({ json: historyRows(2000) })
  await page.locator('[data-column=shifts] [data-windowed] strong').first().waitFor()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await viewport.evaluate(el => el.scrollTop), top)
  await visible(end)
})

test('the first windowed poll measures the short list before replacing estimates', async () => {
  const { page, url } = await freshWorkspace()
  const rows = Array.from({ length: 51 }, (_, i) => ({ id: 'CASE-' + (i + 1), title: 'Title ' + i, revision: 1, status: 'Done' }))
  let count = 50
  await page.route('**/cases?view=board', route => route.fulfill({ json: rows.slice(0, count) }))
  await page.setViewportSize({ width: 1440, height: 700 })
  await page.goto(url)
  await page.locator('[data-column=cases] h2 button').click()
  const group = page.locator('[data-status=Done] .cards')
  const card = group.getByText('Title 41', { exact: true }).locator('..')
  await card.focus()
  const top = await card.evaluate(el => {
    el.scrollIntoView({ block: 'start' })
    return el.getBoundingClientRect().top
  })
  count = 51
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await group.locator('[data-windowed]').waitFor()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.ok(await card.evaluate(el => el === document.activeElement))
  const box = await card.boundingBox()
  assert.ok(Math.abs(box.y - top) < 2, JSON.stringify({ box, top }))
})
