import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describeFixture, writeFixture } from '../../../core/test/project-fixture.ts'
import { archiveCall } from '../../../storage/archive.mjs'
import { freshWorkspace, test } from './fixture.mjs'

test('a fresh project opens its map on the canvas and returns to the last section', async () => {
  const { page, url, cwd } = await freshWorkspace()
  await writeFixture(
    join(cwd, '.shift/settings.toml'),
    'schema_version = 4\n[docs]\nsources = ["guide-1.md","guide-2.md","guide-3.md","guide-4.md","guide-5.md","guide-6.md"]',
  )
  for (let i = 1; i <= 6; i++) {
    const file = 'guide-' + i + '.md'
    await writeFixture(join(cwd, file), '# Руководство ' + i + '\n\nСодержимое файла')
    await describeFixture(cwd, file, 'Описание ' + i)
  }
  await writeFixture(join(cwd, '.shift/annotations/1.md'), '# Переход\n\nКак проверить доставку\n\nТекст аннотации')
  const call = input => archiveCall(join(cwd, '.shift/history.db'), input)
  for (let i = 1; i <= 6; i++) {
    const about = '---\ndescription: Этап ' + i + '\nat: 2026-02-0' + i + 'T12:00:00Z\nafter: native\n---\n'
    const id = await call({ action: 'begin', key: 'saved' + i, about, files: { letter: 'Текст письма ' + i, board: 'Доска' } })
    await call({ action: 'finish', id, state: 'complete', about, limit: 10 })
  }
  const requests = []
  page.on('request', r => requests.push(new URL(r.url()).pathname.split('/').at(-1) + new URL(r.url()).search))
  await page.goto(url)
  const home = page.locator('[data-canvas]')
  const files = page.locator('[data-column=files]')
  const notes = page.locator('[data-column=notes]')
  const shifts = home.getByRole('region', { name: 'Сдвиги' })
  await shifts.getByText('s-b').waitFor()
  assert.deepEqual(await shifts.locator('strong').allTextContents(), ['s-b', 's-9', 's-7', 's-5', 's-3', 's-1'])
  assert.equal(requests.filter(r => r === 'map?view=index').length, 1)
  assert.ok(!requests.some(r => r.startsWith('document?') || r.startsWith('history?')))
  assert.doesNotMatch(await home.innerText(), /Содержимое файла|Текст аннотации|Текст письма/)
  await files.getByText('Описание 1').waitFor()
  assert.equal(await files.locator('strong').count(), 6)
  await files.getByText('guide-6.md').waitFor()
  const search = page.getByRole('searchbox')
  await search.fill('ОПИСАНИЕ 3')
  await files.getByText('guide-3.md').waitFor()
  assert.equal(await files.locator('strong').count(), 1)
  await files.getByRole('button', { name: /guide-3\.md/ }).press('Enter')
  await page.locator('article').getByText('Содержимое файла').waitFor()
  assert.equal(await page.locator('[data-document="guide-3.md"]').getAttribute('aria-current'), 'true')
  await page.locator('.back').click()
  await files.getByText('guide-3.md').waitFor()
  assert.equal(await search.inputValue(), 'ОПИСАНИЕ 3')
  await search.fill('доставку')
  await notes.getByText('Переход').click()
  await page.getByText('Текст аннотации').waitFor()
  await page.locator('.back').click()
  await search.fill('Этап 4')
  const fourth = shifts.getByText('s-7')
  await fourth.hover()
  await shifts.getByText('Этап 4').waitFor()
  await fourth.click()
  await page.getByText('Текст письма 4').waitFor()
  await page.locator('.back').click()
  await home.getByRole('button', { name: 'Карта проекта' }).click()
  await page.locator('article').getByText('guide-3.md').waitFor()
  await page.locator('[data-page=home]').click()
  await home.waitFor()
  await page.reload()
  await home.waitFor()
  const menu = page.locator('#collapse button')
  await menu.click()
  await page.locator('[data-page=home][aria-current=true]').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await menu.getAttribute('aria-expanded'), 'false')
  await menu.click()
  await page.locator('[data-page=cases]').click()
  await page.locator('.board').waitFor()
  await page.reload()
  await page.locator('.board').waitFor()
})

test('the canvas pans, zooms and resets, with a scrollable layout on a phone', async () => {
  const { page, url } = await freshWorkspace()
  await page.goto(url)
  const home = page.locator('[data-canvas]')
  await home.getByText('Здесь появится первое письмо.').waitFor()
  const map = home.getByRole('button', { name: 'Карта проекта' })
  const rect = () => map.boundingBox()
  const start = await rect()
  await home.getByRole('button', { name: 'Перемещать полотно' }).click()
  await page.mouse.move(start.x + 10, start.y + 10)
  await page.mouse.down()
  await page.mouse.move(start.x + 95, start.y + 80, { steps: 5 })
  await page.mouse.up()
  assert.ok((await rect()).x > start.x + 70)
  await home.getByRole('button', { name: 'Вернуть полотно в центр' }).click()
  assert.equal((await rect()).x, start.x)
  await home.getByRole('button', { name: 'Приблизить' }).click()
  assert.ok((await rect()).width > start.width)
  await page.getByRole('button', { name: 'English' }).click()
  await home.getByRole('button', { name: 'Reset zoom' }).click()
  await page.getByRole('button', { name: 'Dark theme' }).click()
  await page.setViewportSize({ width: 320, height: 600 })
  const button = home.getByRole('button', { name: 'Project map' })
  await button.waitFor()
  await page.waitForFunction(() => document.querySelector('[data-column=files]').getBoundingClientRect().top > 0)
  assert.ok((await button.boundingBox()).y > 0)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await home.getByRole('region', { name: 'Shifts' }).getByText('Shifts', { exact: true }).click()
  await page.locator('[data-page=history][aria-current=true]').waitFor({ state: 'attached' })
})

test('the map and timeline share one scroll position under both side lists', async () => {
  const { page, url, cwd } = await freshWorkspace()
  const paths = Array.from({ length: 16 }, (_, i) => 'file-' + (i + 1) + '.md')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version=4\n[docs]\nsources=' + JSON.stringify(paths))
  for (const [i, path] of paths.entries()) {
    await writeFixture(join(cwd, path), '# Заголовок')
    await writeFixture(join(cwd, '.shift/annotations/' + (i + 1) + '.md'), '# Проверка ' + (i + 1) + '\n\nСодержание')
  }
  const call = input => archiveCall(join(cwd, '.shift/history.db'), input)
  const about = '---\ndescription: Продолжить работу\nafter: native\n---'
  const id = await call({ action: 'begin', key: 'one', files: { letter: 'Текст', board: 'Доска' }, about })
  await call({ action: 'finish', id, state: 'complete', about, limit: 10 })
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(url)
  const first = page.locator('[data-column] strong').first()
  const stamp = page.getByText('s-1', { exact: true })
  await stamp.waitFor()
  await first.waitFor()
  const positions = () =>
    page.locator('[data-column]').evaluateAll(columns => columns.map(node => node.querySelector('strong').getBoundingClientRect().top))
  for (const column of ['files', 'notes']) {
    const before = await positions()
    const bounds = await page.locator('[data-column=' + column + ']').boundingBox()
    await page.mouse.move(bounds.x + bounds.width / 2, 370)
    await page.mouse.wheel(0, 160)
    await page.waitForFunction(y => document.querySelector('[data-column] strong').getBoundingClientRect().top < y - 100, before[0])
    const after = await positions()
    assert.deepEqual(
      after.map((y, i) => Math.round(before[i] - y)),
      [160, 160, 160],
    )
  }
  const last = await positions()
  await page.mouse.click(180, 350)
  await page.locator('.back').click()
  await stamp.waitFor()
  assert.deepEqual(await positions(), last)
  await page.setViewportSize({ width: 375, height: 680 })
  await page.getByRole('button', { name: 'Аннотации', exact: true }).press('Enter')
  await page.keyboard.press('Tab')
  const note = page.getByText('Проверка 1', { exact: true })
  assert.ok(
    await note.evaluate(node => node.closest('button') === document.activeElement && node.getBoundingClientRect().top < innerHeight),
  )
})

test('a failed map keeps the menu usable and a missing shift leaves a readable error', async () => {
  const { page, url } = await freshWorkspace()
  await page.route('**/map?view=index', route => route.fulfill({ status: 400, json: { error: 'Index unavailable' } }), { times: 1 })
  await page.route('**/history', route => route.fulfill({ json: [{ id: 's-0000000000000001', about: 'Missing' }] }))
  await page.route('**/history?id=*', route => route.fulfill({ status: 400, json: { error: 'Expired' } }))
  await page.goto(url)
  await page.getByRole('button', { name: /Повторить/ }).click()
  await page.getByText('На карте пока нет аннотаций.').waitFor()
  await page.getByText('s-1', { exact: true }).click()
  await page.locator('#error').waitFor()
  const banner = await page.locator('#error').boundingBox()
  const header = await page.locator('header').boundingBox()
  assert.ok(banner.y >= header.y + header.height)
  await page.locator('#collapse button').click()
  await page.locator('[data-page=cases]').click()
  await page.locator('.board').waitFor()
})

for (const reset of [false, true]) {
  test(
    reset
      ? 'Clearing a search supersedes a pending return to a shift'
      : 'Back restores a shift below the fold once the delayed timeline arrives',
    async () => {
      const { page, url } = await freshWorkspace()
      const rows = Array.from({ length: 30 }, (_, index) => ({
        id: 's-' + (index + 1).toString(16).padStart(16, '0'),
        about: 'Этап ' + (index + 1),
      }))
      await page.route('**/history', route => route.fulfill({ json: rows }))
      await page.route('**/history?id=*', route =>
        route.fulfill({ json: { id: rows[3].id, about: '---\nafter: native\n---', letter: 'Письмо' } }),
      )
      await page.goto(url)
      const item = page.getByText('s-4', { exact: true })
      await item.scrollIntoViewIfNeeded()
      await item.click()
      const delayed = Promise.withResolvers()
      await page.route('**/history', delayed.resolve, { times: 1 })
      await page.locator('.back').click()
      const response = await delayed.promise
      await page.getByText('На карте пока нет документов.').waitFor()
      if (reset) {
        await page.getByRole('searchbox').fill('test')
        await page.getByRole('searchbox').fill('')
      }
      await response.fulfill({ json: rows })
      await item.waitFor()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const bounds = await item.boundingBox()
      assert.equal(bounds.y > 0 && bounds.y + bounds.height < page.viewportSize().height, !reset)
    },
  )
}
