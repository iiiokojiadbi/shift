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
  await page.getByRole('button', { name: 'Открыть полностью' }).click()
  await page.locator('article').getByText('Содержимое файла').waitFor()
  await page.locator('[data-document="guide-3.md"][aria-current=true]').waitFor({ state: 'attached' })
  assert.equal(await page.locator('[data-document="guide-3.md"]').getAttribute('aria-current'), 'true')
  await page.locator('.back').click()
  await files.getByText('guide-3.md').waitFor()
  assert.equal(await search.inputValue(), 'ОПИСАНИЕ 3')
  await search.fill('доставку')
  await notes.getByText('Переход').click()
  await page.locator('[data-preview] article').getByText('Текст аннотации').waitFor()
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
  await page.waitForFunction(() => document.querySelector('[data-column=shifts]').getBoundingClientRect().top > 0)
  assert.ok((await button.boundingBox()).y > 0)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await home.getByRole('region', { name: 'Shifts' }).locator('button[title=Shifts]').click()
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
  const first = page.locator('[data-column=files] strong').first()
  const stamp = page.getByText('s-1', { exact: true })
  await stamp.waitFor()
  await first.waitFor()
  const positions = () =>
    page
      .locator('[data-column=files],[data-column=shifts],[data-column=notes]')
      .evaluateAll(columns => columns.map(node => node.querySelector('strong').getBoundingClientRect().top))
  for (const column of ['files', 'notes']) {
    const before = await positions()
    const bounds = await page.locator('[data-column=' + column + ']').boundingBox()
    await page.mouse.move(bounds.x + bounds.width / 2, 370)
    await page.mouse.wheel(0, 160)
    await page.waitForFunction(y => document.querySelector('[data-column=files] strong').getBoundingClientRect().top < y - 100, before[0])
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
  await page.locator('[data-column=notes] h2 button').press('Enter')
  await page.getByRole('button', { name: 'К списку' }).click()
  const note = page.locator('[data-list-items=notes] button').first()
  await note.press('Enter')
  await page.locator('[data-preview] article').getByText('Проверка 1', { exact: true }).waitFor()
  await page.getByRole('tab', { name: 'Аннотации' }).click()
  await page.locator('[data-mode=overview]').waitFor()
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
  await page.locator('[data-preview] [role=alert]').waitFor()
  await page.getByRole('button', { name: 'Открыть полностью' }).click()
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
      await page.getByRole('button', { name: 'Открыть полностью' }).click()
      await page.locator('article').getByText('Письмо', { exact: true }).waitFor()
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

test('a step stops at the first fully visible edge on either side and leaves the middle three on launch', async () => {
  const { page, url } = await freshWorkspace()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(url)
  const col = key => page.locator('[data-column=' + key + ']')
  const prev = page.getByRole('button', { name: 'Предыдущий раздел' })
  const next = page.getByRole('button', { name: 'Следующий раздел' })
  const centered = key =>
    page.waitForFunction(key => {
      const rect = document.querySelector('[data-column=' + key + ']').getBoundingClientRect()
      return Math.abs(rect.x + rect.width / 2 - innerWidth / 2) < 2
    }, key)
  await col('shifts').waitFor()
  await centered('shifts')
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 800 })
    await centered('shifts')
    const left = await col('cases').boundingBox()
    const right = await col('ideas').boundingBox()
    assert.ok(left.x < 0 && left.x + left.width > 0 && right.x > 0 && right.x < width)
    await prev.click()
    await page.locator('button[aria-label="Предыдущий раздел"]:disabled').waitFor()
    const first = await col('cases').boundingBox()
    assert.ok(first.x >= 0 && first.x < width * 0.1)
    await next.click()
    await centered('shifts')
    await next.click()
    await centered('notes')
    await next.click()
    await page.locator('button[aria-label="Следующий раздел"]:disabled').waitFor()
    const last = await col('decisions').boundingBox()
    assert.ok(last.x + last.width <= width + 1 && last.x + last.width > width * 0.9)
    await page.getByRole('button', { name: 'Вернуть полотно в центр' }).click()
    await centered('shifts')
  }
  await page.setViewportSize({ width: 375, height: 740 })
  await centered('shifts')
  await next.click()
  await centered('notes')
  await prev.click()
  await centered('shifts')
})

test('horizontal tabs show the first item, a selected row, and return to the overview when clicked again', async () => {
  const { page, url, cwd, run } = await freshWorkspace()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version=4\n[docs]\nsources=["a.md","b.md"]')
  await writeFixture(join(cwd, 'a.md'), '# Первая страница')
  await writeFixture(join(cwd, 'b.md'), '# Вторая страница')
  await writeFixture(join(cwd, '.shift/annotations/1.md'), '# Проверка\n\nВажная заметка')
  await writeFixture(
    join(cwd, '.shift/decisions'),
    '## Правила\n- Проверить настройки\n  Permanent main\n## Сроки\n- Временное правило\n  Until После проверки',
  )
  run('case', 'create', 'Задача', '--description', 'Описание карточки')
  run('idea', 'create', 'Заголовок идеи', '--point', 'Первый пункт')
  const call = input => archiveCall(join(cwd, '.shift/history.db'), input)
  const about = '---\ndescription: Свежая запись\nafter: continue\n---'
  const id = await call({ action: 'begin', key: 'shift', about, files: { letter: 'Сохраненное письмо', board: 'Доска' } })
  await call({ action: 'finish', id, state: 'complete', about, limit: 10 })
  await page.goto(url)
  await page.locator('[data-column=files] h2 button').click()
  const body = page.locator('[data-preview]')
  await body.getByText('Первая страница').waitFor()
  const list = page.locator('[data-list-items=files]')
  assert.ok((await list.boundingBox()).x > (await body.boundingBox()).x + (await body.boundingBox()).width)
  await list.getByText('b.md').click()
  await body.getByText('Вторая страница').waitFor()
  const tab = name => page.getByRole('tab', { name, exact: true })
  await tab('Документы').press('ArrowRight')
  await body.getByText('Сохраненное письмо').waitFor()
  for (const [label, excerpt] of [
    ['Аннотации', 'Важная заметка'],
    ['Дела', 'Описание карточки'],
    ['Идеи', 'Первый пункт'],
    ['Решения', 'Проверить настройки'],
  ]) {
    await tab(label).click()
    await body.getByText(excerpt, { exact: false }).waitFor()
    assert.equal(await tab(label).getAttribute('aria-selected'), 'true')
  }
  assert.match(await body.innerText(), /main/)
  await page.locator('[data-list-items=decisions]').getByText('Сроки').click()
  await body.getByText(/После проверки/).waitFor()
  await tab('Решения').click()
  await page.locator('[data-mode=overview]').waitFor()
  await page.locator('[data-column=files] h2 button').click()
  await body.getByText('Первая страница').waitFor()
  await page.mouse.move(430, 400)
  await page.mouse.wheel(730, 0)
  await tab('Сдвиги').and(page.locator('[aria-selected=true]')).waitFor()
  await body.getByText('Сохраненное письмо').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('[data-mode=overview]').waitFor()
})

test('a newer selection wins over a pending editor, and saving the chosen case refreshes Home', async () => {
  const { page, url, run } = await freshWorkspace()
  run('case', 'create', 'Первое дело', '--description', 'Первая запись')
  run('case', 'create', 'Второе дело', '--description', 'Вторая запись')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(url)
  await page.locator('[data-column=cases] h2 button').click()
  const list = page.locator('[data-list-items=cases]')
  const open = page.getByRole('button', { name: 'Открыть полностью' })
  await page.locator('[data-preview] article').waitFor()
  const pending = Promise.withResolvers()
  await page.route('**/cases?view=editor*', pending.resolve, { times: 1 })
  await open.click()
  const old = await pending.promise
  await list.getByText('Первое дело').click()
  await page.locator('[data-preview]').getByText('Первая запись').waitFor()
  const received = page.waitForResponse('**/cases?view=editor*')
  await old.continue()
  await (await received).finished()
  await page.evaluate(() => new Promise(requestAnimationFrame))
  assert.equal(await page.getByRole('dialog').count(), 0)
  await open.click()
  const title = page.getByRole('textbox', { name: 'Название', exact: true })
  await page.locator('[data-title] button').click()
  assert.equal(await title.inputValue(), 'Первое дело')
  await title.fill('Новый заголовок')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await list.getByText('Новый заголовок').waitFor()
  await page.locator('[data-preview]').getByText('Новый заголовок').waitFor()
})

test('retrying a failed shift list reads it again and the timeline stays in place on hover', async () => {
  const { page, url } = await freshWorkspace()
  const rows = [1, 2].map(i => ({ id: 's-' + String(i).padStart(16, '0'), about: 'Письмо ' + i }))
  await page.route('**/history', route => route.fulfill({ json: rows }))
  await page.route('**/history', route => route.fulfill({ status: 400, json: { error: 'Unavailable' } }), { times: 1 })
  await page.route('**/history?id=*', route => route.fulfill({ json: { letter: 'Продолжаем' } }))
  await page.goto(url)
  const shifts = page.locator('[data-column=shifts]')
  await shifts.locator('h2 button').click()
  await page.getByRole('button', { name: 'Повторить' }).click()
  await page.locator('[data-preview] article').getByText('Продолжаем').waitFor()
  await page.getByRole('tab', { name: 'Сдвиги' }).click()
  await page.mouse.move(0, 0)
  const item = shifts.locator('button').filter({ hasText: 's-2' })
  const line = () =>
    item.evaluate(node => {
      const style = getComputedStyle(node, '::before')
      return [
        node.getBoundingClientRect().left + parseFloat(style.left) + parseFloat(style.borderLeftWidth) / 2,
        parseFloat(style.borderLeftWidth),
      ]
    })
  const [x, width] = await line()
  await item.hover()
  const [left, thickness] = await line()
  assert.equal(x, left)
  assert.ok(thickness > width)
})

test('a slower refresh from a previous case save cannot replace the new case title', async () => {
  const { page, url, run } = await freshWorkspace()
  run('case', 'create', 'Начало', '--description', 'Детали')
  await page.goto(url)
  await page.locator('[data-column=cases] h2 button').click()
  const preview = page.locator('[data-preview]')
  async function rename(title) {
    await preview.getByRole('button', { name: 'Открыть полностью' }).click()
    await page.locator('[data-title] button').click()
    await page.locator('[name=title]').fill(title)
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await page.locator('[data-title]').waitFor({ state: 'detached' })
  }
  const pending = Promise.withResolvers()
  await page.route('**/cases?view=board', pending.resolve, { times: 1 })
  await rename('Первое изменение')
  const previous = await pending.promise
  const response = await previous.fetch()
  await rename('Последнее изменение')
  await preview.getByText('Последнее изменение').waitFor()
  const received = page.waitForResponse('**/cases?view=board')
  await previous.fulfill({ response })
  await (await received).finished()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await preview.locator('h2').first().innerText(), 'Последнее изменение')
})

test('selecting another idea supersedes a delayed open without an error', async () => {
  const { page, url, run } = await freshWorkspace()
  run('idea', 'create', 'Первая идея', '--point', 'Один')
  run('idea', 'create', 'Вторая идея', '--point', 'Два')
  await page.goto(url)
  await page.locator('[data-column=ideas] h2 button').click()
  const list = page.locator('[data-list-items=ideas] button')
  await list.first().waitFor()
  const pending = Promise.withResolvers()
  await page.route('**/ideas', pending.resolve, { times: 1 })
  await page.getByRole('button', { name: 'Открыть полностью' }).click()
  const route = await pending.promise
  await list.last().click()
  const response = page.waitForResponse('**/ideas')
  await route.continue()
  await (await response).finished()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await page.locator('#error').textContent(), '')
  assert.equal(await list.last().getAttribute('aria-current'), 'true')
})
