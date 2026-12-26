import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFixture } from '../../../core/test/project-fixture.ts'
import { archiveCall } from '../../../storage/archive.mjs'
import { test, workspace } from './fixture.mjs'

test('nested notes share a heading and keep keyboard navigation across branches', async () => {
  const { page, cwd, url } = await workspace()
  const file = 'guide.md'
  await writeFixture(join(cwd, file), '# Guide\n## Settings\n### Read\nOpen\n### Save\nWrite\n## Other\n### Read\nInspect')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["guide.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  await call({
    action: 'shadow-annotate',
    revision,
    hints: [
      { section: 'Overview', lines: '2', text: 'Start here' },
      { section: 'Reading', lines: '3-4', text: 'Read details' },
      { section: 'Saving', lines: '5-6', text: 'Save details' },
      { section: 'Inspection', lines: '8-9', text: 'Inspect details' },
    ],
  })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const panel = page.locator('[data-shadow-hints]')
  const cards = panel.locator('button[aria-pressed]')
  const titles = cards.locator('strong')
  await titles.last().waitFor()
  assert.deepEqual(await titles.allTextContents(), ['Overview', 'Reading', 'Saving', 'Inspection'])
  const settings = await titles.first().boundingBox()
  const child = await titles.nth(1).boundingBox()
  assert.ok(child.x > settings.x)
  assert.equal((await titles.nth(2).boundingBox()).x, child.x)
  assert.equal(await panel.getByText('Settings', { exact: true }).count(), 1)
  await panel.getByText('Other', { exact: true }).waitFor()
  await panel.getByRole('button', { name: /Reading/ }).click()
  await page.locator('article button[aria-pressed=true][aria-label*="Settings / Reading"]').waitFor()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  assert.ok(await cards.last().evaluate(el => el === document.activeElement))
  await page.keyboard.press('Enter')
  await page.locator('article button[aria-pressed=true][aria-label*="Other / Inspection"]').waitFor()
  assert.equal(await panel.locator('button[tabindex="0"]').count(), 1)
  await page.keyboard.press('ArrowUp')
  assert.ok(await cards.nth(2).evaluate(el => el === document.activeElement))
})

test('Shadow Docs margin follows source blocks both ways, pauses for drafts and adapts to a phone', async () => {
  const { page, cwd, url } = await workspace()
  const file = 'notes.md'
  const original = '# A\n## Repeat\n\nFirst\n\n# B\n\n## Repeat B\n\nSecond\n\n'
  await writeFixture(join(cwd, file), original)
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["notes.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  await call({
    action: 'shadow-annotate',
    revision,
    hints: [
      { section: '', text: 'File note' },
      { section: 'First part', lines: '2-4', text: 'First note' },
      { section: 'Second part', lines: '8-9', text: 'Second note' },
      { section: 'Excerpt', text: 'Passage note', lines: '10' },
    ],
  })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const notes = page.locator('[data-shadow-hints]')
  const toggle = page.locator('[data-annotated] [aria-expanded]')
  const markers = page.locator('article button[aria-pressed]')
  const text = page.locator('article [name=record]')
  const save = page.getByRole('button', { name: /^(Save|Сохранить)$/ })
  const trailing = text.locator('p').last()
  await trailing.hover()
  assert.equal((await trailing.innerText()).trim(), '')
  await page.locator('article .md-rail button').last().click()
  await page.locator('.md-popup:visible').getByRole('button', { name: 'Удалить блок' }).click()
  assert.equal(await text.locator('p').last().innerText(), 'Second')
  assert.ok(await save.isDisabled())
  assert.equal(await notes.locator('[role=status]').count(), 0)
  await notes.getByText('Second note').click()
  await page.locator('article button[aria-pressed=true]').waitFor()
  assert.equal(await markers.count(), 3)
  const mark = await markers.nth(1).boundingBox()
  const heading = await text.locator('h2').last().boundingBox()
  assert.ok(Math.abs(mark.y - heading.y) < 2)
  assert.equal(await markers.nth(1).getAttribute('aria-pressed'), 'true')
  const firstMarker = await markers.first().elementHandle()
  await toggle.click()
  await notes.waitFor({ state: 'hidden' })
  assert.ok(await firstMarker.evaluate(el => el.isConnected))
  await markers.first().click()
  await notes.waitFor()
  await notes.locator('[aria-pressed=true]').getByText('First note').waitFor()
  await text.getByText('Second').click()
  await notes.locator('[aria-pressed=true]').getByText('Passage note').waitFor()
  assert.ok(await save.isDisabled())
  await page.keyboard.press('End')
  await page.keyboard.insertText(' other')
  await notes.locator('[role=status]').waitFor()
  assert.equal(await markers.count(), 0)
  assert.ok(await notes.locator('button', { hasText: 'Passage note' }).isDisabled())
  await page.keyboard.press('Control+z')
  await markers.first().waitFor()
  assert.ok(await save.isDisabled())
  await page.setViewportSize({ width: 1024, height: 700 })
  await notes.waitFor({ state: 'hidden' })
  await toggle.click()
  await notes.waitFor()
  const sidebar = page.locator('#sidebar')
  assert.ok((await notes.boundingBox()).x >= (await sidebar.boundingBox()).width)
  await page.mouse.click(120, 120)
  await notes.waitFor({ state: 'hidden' })
  await page.locator('#collapse button').click()
  await toggle.click()
  await notes.waitFor()
  assert.ok(await notes.evaluate(node => node.matches(':modal')))
  assert.ok((await notes.boundingBox()).x >= (await sidebar.boundingBox()).width)
  await page.keyboard.press('Escape')
  await notes.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1440, height: 700 })
  await page.locator('[data-annotated]:not([data-narrow])').waitFor()
  await notes.waitFor()
  assert.ok(
    (await notes.boundingBox()).x >= (await page.locator('article').boundingBox()).x + (await page.locator('article').boundingBox()).width,
  )
  await page.setViewportSize({ width: 375, height: 700 })
  await notes.waitFor({ state: 'hidden' })
  await markers.first().click()
  await notes.waitFor()
  await notes.getByText('Second note').click()
  await notes.waitFor({ state: 'hidden' })
  assert.equal(await markers.nth(1).getAttribute('aria-pressed'), 'true')
  await toggle.click()
  await notes.waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.keyboard.press('Escape')
  await notes.waitFor({ state: 'hidden' })
  await toggle.click()
  await notes.waitFor()
  const sheet = await notes.boundingBox()
  await page.mouse.move(sheet.x + sheet.width / 2, sheet.y + 10)
  await page.mouse.down()
  await page.mouse.move(sheet.x + sheet.width / 2, sheet.y + 96, { steps: 4 })
  await page.mouse.up()
  await notes.waitFor({ state: 'hidden' })
  await text.getByText('Second').click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' update')
  await save.click()
  await page.locator('[data-shadow-hints] [data-review]').first().waitFor({ state: 'attached' })
  await page.locator('article [data-candidate]').first().waitFor()
  assert.equal(await markers.count(), 1)
  assert.equal(await page.locator('article button[data-candidate]').count(), 0)
  await toggle.click()
  await notes.locator('[data-review]').first().waitFor()
  assert.equal(await notes.evaluate(el => el.style.translate), '')
  assert.ok(await notes.locator('button[data-review]').first().isDisabled())
  assert.doesNotMatch(await notes.innerText(), /Second note|Passage note/)
  assert.equal(await readFile(join(cwd, file), 'utf8'), original.replace('Second', 'Second update'))
})

test('annotation lists and markers each take one Tab stop and restore keyboard focus', async () => {
  const { page, cwd, url } = await workspace()
  const file = 'notes.md'
  const summary = 'Long guidance including ' + 'an/unbroken/path/'.repeat(12)
  const source = '## Start\n\nFirst paragraph\n\n## Old\n\nWas here\n\n## Last\n\nRemember this line'
  await writeFixture(join(cwd, file), source)
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["notes.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  await call({
    action: 'shadow-annotate',
    revision,
    hints: [
      { section: 'Opening', lines: '1-3', text: summary },
      { section: 'Historical', lines: '7', text: 'Check this' },
    ],
  })
  await writeFixture(join(cwd, file), source.replace('Was here', 'Updated'))
  const updated = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  await call({ action: 'shadow-pin', section: 'Remember', lines: '11', text: '', revision: updated.revision })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const notes = page.locator('[data-shadow-hints]')
  const cards = notes.locator('button[aria-pressed]')
  const markers = page.locator('article button[aria-pressed]')
  const focused = locator => locator.evaluate(el => el === document.activeElement && el.tabIndex === 0)
  const stops = async () => {
    for (const group of [cards, markers]) assert.equal(await group.evaluateAll(nodes => nodes.filter(el => el.tabIndex === 0).length), 1)
  }
  const preview = notes.getByText(summary)
  await preview.waitFor()
  assert.ok(await preview.evaluate(el => el.scrollWidth > el.clientWidth))
  assert.ok(await cards.last().isDisabled())
  assert.match(await cards.nth(1).innerText(), /Закреплено/)
  await stops()
  await markers.first().press('Enter')
  await notes.locator('[aria-pressed=true]:focus').waitFor()
  assert.ok(await preview.evaluate(el => el.scrollWidth === el.clientWidth && el.offsetHeight > 40))
  await page.keyboard.press('ArrowDown')
  assert.ok(await focused(cards.nth(1)))
  await page.keyboard.press('ArrowDown')
  assert.ok(await focused(cards.last()))
  await page.keyboard.press('Enter')
  assert.equal(await markers.first().getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Escape')
  await notes.waitFor({ state: 'hidden' })
  assert.ok(await focused(markers.first()))
  await page.keyboard.press('ArrowDown')
  assert.ok(await focused(markers.last()))
  await page.keyboard.press('Enter')
  await notes.locator('[data-pin]:focus').waitFor()
  await stops()
  await page.keyboard.press('Home')
  assert.ok(await focused(cards.first()))
  await page.keyboard.press('Enter')
  await cards.first().getByText(summary).waitFor()
  assert.equal(await markers.first().getAttribute('aria-pressed'), 'true')
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('[data-annotated][data-narrow]').waitFor()
  await notes.waitFor({ state: 'hidden' })
  const toggle = page.locator('[data-annotated] [aria-expanded]')
  assert.ok(await toggle.evaluate(el => el === document.activeElement))
  await page.keyboard.press('Enter')
  await notes.locator('button[aria-pressed]:focus').waitFor()
  await page.keyboard.press('End')
  assert.ok(await focused(cards.last()))
  assert.ok(await notes.evaluate(el => el.scrollWidth === el.clientWidth))
  await page.keyboard.press('Escape')
  assert.ok(await toggle.evaluate(el => el === document.activeElement))
  await markers.last().press('Enter')
  await notes.locator('[data-pin]:focus').waitFor()
  const sheet = await notes.boundingBox()
  const last = await cards.nth(1).boundingBox()
  // The focused card must stay above the sheet's bottom fade.
  assert.ok(Math.round(sheet.y + sheet.height - last.y - last.height) >= 24)
  const mark = await markers.last().boundingBox()
  assert.ok(mark.y + mark.height < sheet.y)
  assert.ok(mark.y > (await toggle.boundingBox()).y + (await toggle.boundingBox()).height)
  await page.keyboard.press('Escape')
  assert.ok(await focused(markers.last()))
})

test('Escape and reopening a note keep the focused marker and long paragraphs in place', async () => {
  const { page, cwd, url } = await workspace()
  const file = 'guide.md'
  const paragraph = 'A paragraph of text that wraps as the page width changes. '.repeat(120)
  await writeFixture(join(cwd, file), paragraph + '\n\n## Middle\n\n' + paragraph)
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]')
  const db = join(cwd, '.shift/history.db')
  const { revision } = (await archiveCall(db, { action: 'shadow-inspect', file, prepare: true })).prepared
  await archiveCall(db, { action: 'shadow-write', file, revision, section: 'Middle passage', lines: '3', text: 'Check the passage' })
  await page.setViewportSize({ width: 1190, height: 640 })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const marker = page.locator('article button[aria-pressed]')
  await page.locator('[data-shadow-hints]').waitFor()
  await marker.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const start = await marker.boundingBox()
  await marker.press('Enter')
  await page.locator('[data-shadow-hints] button[aria-pressed=true]:focus').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('[data-shadow-hints]').waitFor({ state: 'hidden' })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.ok(await marker.evaluate(el => el === document.activeElement))
  const visible = async () => {
    const box = await marker.boundingBox()
    assert.ok(box.y >= 48 && box.y + box.height <= 640, JSON.stringify(box))
    assert.deepEqual(box, start)
  }
  await visible()
  await page.keyboard.press('Enter')
  await page.locator('[data-shadow-hints] button[aria-pressed=true]:focus').waitFor()
  await visible()
})

test('a long margin follows the reading position and both kinds of table scroll on a phone', async () => {
  const { page, cwd, url } = await workspace()
  const file = 'guide.md'
  const hints = Array.from({ length: 40 }, (_, i) => ({ section: 'Note ' + i, lines: String(4 * i + 1), text: 'Advice ' + i }))
  const table = '| Action | Source | Consumer | Test |\n|---|---|---|---|\n| Change | Code | Reader | Check |'
  const source =
    hints.map(item => '## Part ' + item.lines + '\n\nText').join('\n\n') +
    '\n\n' +
    table +
    '\n\n' +
    table.replace('Code', '<kbd>Code</kbd>')
  await writeFixture(join(cwd, file), source)
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  await call({ action: 'shadow-annotate', revision, hints })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.locator('article').getByRole('button', { name: file, exact: true }).click()
  const markers = page.locator('article button[aria-pressed]')
  const marker = markers.nth(20)
  const leading = markers.first()
  await leading.click()
  const top = await page.locator('[data-shadow-hints] button[aria-pressed=true]').boundingBox()
  assert.ok(Math.abs(top.y + top.height / 2 - (await leading.boundingBox()).y - 12) < 70)
  await marker.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await marker.click()
  const selected = page.locator('[data-shadow-hints] button[aria-pressed=true]')
  await selected.getByText('Advice 20').waitFor()
  await page.waitForFunction(() => {
    const center = el => el.getBoundingClientRect().top + el.offsetHeight / 2
    return (
      Math.abs(
        center(document.querySelector('article button[aria-pressed=true]')) -
          center(document.querySelector('[data-shadow-hints] button[aria-pressed=true]')),
      ) < 2
    )
  })
  await page.mouse.move(0, 0)
  await page.evaluate(() => scrollTo(0, 0))
  await page.waitForFunction(() => {
    const first = document.querySelector('[data-shadow-hints] button[aria-pressed]')
    return first.getBoundingClientRect().top >= first.parentElement.getBoundingClientRect().top
  })
  assert.match(await selected.innerText(), /Advice 20/)
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 })
    await page.locator('[data-annotated][data-narrow]').waitFor()
    for (const selector of ['.tableWrapper', '[data-source-block]']) {
      const table = page.locator('article ' + selector + ' table')
      assert.ok(
        await table.evaluate(el => {
          const wrapper = el.parentElement
          wrapper.scrollLeft = 100
          return wrapper.scrollLeft > 0 && Array.from(el.rows[0].cells).every(cell => cell.offsetWidth >= 120)
        }),
      )
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
})
