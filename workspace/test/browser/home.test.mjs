import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
  await page.locator('.detail-nav small', { hasText: 'guide-3.md' }).waitFor()
  assert.equal(await page.locator('#sidebar, #project-menu').count(), 0)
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
  await page.locator('#back-to-canvas').click()
  await home.waitFor()
  await page.reload()
  await home.waitFor()
  const picker = page.locator('#project-name button')
  assert.equal(await page.locator('#collapse, #sidebar, #project-menu').count(), 0)
  await page.setViewportSize({ width: 320, height: 640 })
  await picker.press('Enter')
  const project = page.getByRole('option', { selected: true })
  await project.locator('small').waitFor()
  assert.deepEqual((await project.innerText()).split('\n'), [await picker.locator(':scope > span').textContent(), cwd])
  assert.ok(await project.evaluate(item => item.scrollWidth <= item.clientWidth && item.getBoundingClientRect().right <= innerWidth))
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.locator('[data-column=cases] [data-page=cases]').click()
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
  const note = page.locator('[data-list-items=notes] [data-index] button').first()
  await note.press('Enter')
  await page.locator('[data-preview] article').getByText('Проверка 1', { exact: true }).waitFor()
  await page.getByRole('tab', { name: 'Аннотации' }).click()
  await page.locator('[data-mode=overview]').waitFor()
})

test('a failed map keeps the board usable and a missing shift leaves a readable error', async () => {
  const { page, url } = await freshWorkspace()
  await page.route('**/map?view=index', route => route.fulfill({ status: 400, json: { error: 'Index unavailable' } }), { times: 1 })
  await page.route('**/history', route => route.fulfill({ json: [{ id: 's-0000000000000001', about: 'Missing' }] }))
  await page.route('**/history?id=*', route => route.fulfill({ status: 400, json: { error: 'Expired' } }))
  await page.goto(url)
  await page.locator('[data-column=cases] [data-page=cases]').waitFor()
  await page.getByRole('button', { name: /Повторить/ }).click()
  await page.getByText('На карте пока нет аннотаций.').waitFor()
  await page.getByText('s-1', { exact: true }).click()
  await page.locator('[data-preview] [role=alert]').waitFor()
  await page.getByRole('button', { name: 'Открыть полностью' }).click()
  await page.locator('#error').waitFor()
  const banner = await page.locator('#error').boundingBox()
  const header = await page.locator('header').boundingBox()
  assert.ok(banner.y >= header.y + header.height)
  await page.getByRole('tab', { name: 'Сдвиги' }).click()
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
  const board = page.locator('[data-section=cases] .board')
  const first = board.getByText('Первое дело')
  await first.waitFor()
  const pending = Promise.withResolvers()
  await page.route('**/cases?view=editor*', pending.resolve, { times: 1 })
  await board.getByText('Второе дело').click()
  const old = await pending.promise
  await first.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Первая запись').waitFor()
  const received = page.waitForResponse('**/cases?view=editor*')
  await old.continue()
  await (await received).finished()
  await page.evaluate(() => new Promise(requestAnimationFrame))
  assert.equal(await dialog.count(), 1)
  assert.equal(await dialog.locator('[data-case-id]').textContent(), 'CASE-1')
  const title = page.getByRole('textbox', { name: 'Название', exact: true })
  await page.locator('[data-title] button').click()
  assert.equal(await title.inputValue(), 'Первое дело')
  await title.fill('Новый заголовок')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await board.getByText('Новый заголовок').waitFor()
  await page.getByRole('tab', { name: 'Дела' }).click()
  await page.locator('[data-column=cases]').getByText('Новый заголовок').waitFor()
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
  const card = page.locator('.board .card')
  async function rename(title) {
    await card.click()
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
  await card.getByText('Последнее изменение').waitFor()
  const received = page.waitForResponse('**/cases?view=board')
  await previous.fulfill({ response })
  await (await received).finished()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await card.locator('strong').innerText(), 'Последнее изменение')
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

test('Back to canvas lines up with Overview across reports and full views', async () => {
  const { page, cwd, url } = await freshWorkspace()
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version=4\n[docs]\nsources=["guide.md"]')
  await writeFixture(join(cwd, 'guide.md'), '# Руководство')
  const db = join(cwd, '.shift/history.db')
  const about = '---\ndescription: Этап\nafter: native\n---\n'
  const id = await archiveCall(db, { action: 'begin', key: 'saved', about, files: { letter: 'Письмо', board: 'Доска' } })
  await archiveCall(db, { action: 'finish', id, state: 'complete', about, limit: 10 })
  await page.goto(url)
  const back = page.locator('#back-to-canvas')
  const detail = page.locator('.detail-nav .back')
  const center = async button => {
    const box = await button.boundingBox()
    return box.y + box.height / 2
  }
  for (const width of [1440, 1120, 768, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await page.locator('[data-column=files] h2 button').click()
    const overview = page.locator('[data-preview] .back')
    await overview.waitFor()
    const row = await center(overview)
    const compare = async button => {
      const difference = Math.abs((await center(button)) - row)
      assert.ok(difference < 3, `Return button moved by ${difference}px at ${width}px`)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    for (const key of ['sizes', 'journal']) {
      await page.locator('[data-report=' + key + ']').click()
      const heading = page.locator('[data-report-view=' + key + '] h2').first()
      await heading.waitFor()
      await compare(back)
      if (width >= 1120) {
        const rect = await back.boundingBox()
        assert.ok(rect.x + rect.width <= (await heading.boundingBox()).x)
        assert.ok(Math.abs((await center(heading)) - row) < 4)
      }
    }
    await back.click()
    const checkDetail = async title => {
      await page.getByRole('button', { name: 'Открыть полностью' }).click()
      await detail.waitFor()
      if (width < 1160) await page.getByRole('heading', { name: title, exact: true }).waitFor()
      await compare(detail)
      await detail.click()
    }
    await checkDetail('Документы')
    await page.locator('[data-column=shifts] h2 button').click()
    await checkDetail('Сдвиги')
    for (const key of ['map', 'code', 'ideas']) {
      await page.locator(`[data-column] [data-page=${key}]`).click()
      await back.waitFor()
      await compare(back)
      await back.click()
    }
  }
})

test('the report shortcuts open outside the canvas and return to the selected document', async () => {
  const { page, cwd, url } = await freshWorkspace()
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version=4\n[docs]\nsources=["a.md","b.md"]')
  await writeFixture(join(cwd, 'a.md'), '# Один')
  await writeFixture(join(cwd, 'b.md'), '# Два')
  const log = path =>
    archiveCall(join(cwd, '.shift/history.db'), {
      action: 'context-put',
      host: 'pi',
      role: 'main',
      session: 'a',
      source: 'shift-read',
      kind: 'read',
      path,
      text: 'Текст чтения',
    })
  await log('a.md')
  await page.goto(url)
  const sizes = page.locator('header').getByRole('button', { name: 'Размер контекста' })
  const journal = page.locator('header').getByRole('button', { name: 'Журнал' })
  const search = page.getByRole('searchbox')
  await search.fill('.md')
  await page.locator('[data-column=files] h2 button').click()
  await page.locator('[data-list-items=files]').getByText('b.md').click()
  await page.locator('[data-preview="b.md"] article').waitFor()
  await sizes.press('Enter')
  await page.locator('[data-size=session]').waitFor()
  assert.equal(await page.locator('[data-canvas]').count(), 0)
  assert.ok(await page.locator('#sidebar').isHidden())
  const worker = page.getByText('Worker', { exact: true })
  await worker.click()
  await page.locator('[data-size=session]').waitFor()
  await journal.click()
  const items = page.locator('.entry.context')
  await items.filter({ hasText: 'a.md' }).waitFor()
  await log('b.md')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await items.filter({ hasText: 'b.md' }).click()
  await page.locator('article').getByText('Текст чтения').waitFor()
  await page.locator('.back').click()
  await items.first().waitFor()
  assert.equal(await journal.getAttribute('aria-current'), 'page')
  await sizes.click()
  await page.locator('[data-size=session]').waitFor()
  assert.equal(await worker.locator('..').getAttribute('aria-checked'), 'true')
  await page.locator('#back-to-canvas').click()
  await page.locator('[data-preview="b.md"] article').getByText('Два').waitFor()
  assert.equal(await search.inputValue(), '.md')
  assert.equal(await page.locator('[data-column]').count(), 6)
})

test('cases open directly from the index and the board shares moves, edits and live updates', async () => {
  const { page, run, url } = await freshWorkspace()
  const task = run('case', 'create', 'Проверка статуса', '--description', 'Сверить подпись', '--source', 'guide.md')
  run('case', 'create', 'Другая задача')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(url)
  const index = page.locator('[data-column=cases]')
  await index.getByText(task.title).click()
  const dialog = page.getByRole('dialog')
  const details = dialog.getByRole('group', { name: 'Свойства', exact: true })
  const text = dialog.getByText('Сверить подпись')
  await text.waitFor()
  assert.ok((await details.boundingBox()).x > (await text.boundingBox()).x + (await text.boundingBox()).width)
  await details.getByText('guide.md').waitFor()
  await dialog.getByRole('button', { name: 'Назад' }).click()
  await page.locator('[data-mode=overview]').waitFor()
  await index.locator('h2 button').click()
  const board = page.locator('.board')
  await board.getByText(task.title).waitFor()
  assert.equal(await board.locator('.column').count(), 4)
  assert.equal(await page.locator('[data-preview]').count(), 0)
  const search = page.getByRole('searchbox')
  await search.fill('статуса')
  assert.equal(await board.locator('.card').count(), 1)
  await board.locator('.card').dragTo(board.locator('[data-status="In Progress"]'))
  await board.locator('[data-status="In Progress"] .card').waitFor()
  await board.locator('.card').press('Enter')
  const status = details.getByRole('combobox', { name: 'Статус' })
  await status.getByText('В работе').waitFor()
  await status.press('Enter')
  await page.getByRole('listbox').waitFor()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await board.locator('[data-status=Done] .card').waitFor()
  await page.locator('[data-report=journal]').click()
  await page.locator('#back-to-canvas').click()
  await board.locator('[data-status=Done] .card').waitFor()
  assert.equal(await search.inputValue(), 'статуса')
  const next = run('case', 'create', 'Проверка статуса извне')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await board.getByText(next.title).waitFor()
  await page.getByRole('tab', { name: 'Дела' }).click()
  await index.getByText(next.title).waitFor()
  await index
    .getByRole('button', { name: /CASE-1/ })
    .getByText('Готово')
    .waitFor()
})

test('the header, phone board and property switch fit and keep unsaved changes', async () => {
  const { page, run, url } = await freshWorkspace()
  run('case', 'create', 'Задача с длинным названием', '--description', 'Подробности')
  await page.goto(url)
  const tools = page.locator('#report-tools')
  const header = page.locator('header')
  const checkWidth = async () => {
    assert.ok(await header.evaluate(node => node.scrollWidth <= node.clientWidth))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width)
  }
  for (const width of [1440, 1160, 820, 375, 320]) {
    await page.setViewportSize({ width, height: 750 })
    await checkWidth()
    const search = await page.getByRole('searchbox').boundingBox()
    const bounds = await tools.boundingBox()
    assert.ok(search.x + search.width <= bounds.x || search.y >= bounds.y + bounds.height)
  }
  await page.locator('[data-column=cases] h2 button').click()
  await page.locator('.card').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Подробности').waitFor()
  await dialog.getByText('Свойства', { exact: true }).click()
  await dialog.getByRole('combobox', { name: 'Статус' }).waitFor()
  assert.ok(await dialog.getByText('Подробности').isHidden())
  await dialog.getByText('Текст', { exact: true }).click()
  await dialog.locator('[data-title] button').click()
  await dialog.locator('[name=title]').fill('Черновик')
  await dialog.getByRole('button', { name: 'Доска', exact: true }).click()
  await page.getByRole('button', { name: 'Продолжить редактирование' }).click()
  assert.equal(await dialog.locator('[name=title]').inputValue(), 'Черновик')
  await dialog.getByRole('button', { name: 'Доска', exact: true }).click()
  await page.getByRole('button', { name: 'Не сохранять' }).click()
  await page.locator('.board').getByText('Задача с длинным названием').waitFor()
  await page.getByRole('button', { name: 'English' }).click()
  await page.getByRole('button', { name: 'Dark theme' }).click()
  await tools.getByRole('button', { name: 'Activity log' }).click()
  await page.locator('#back-to-canvas').waitFor()
  await checkWidth()
  await tools.getByRole('button', { name: 'Context size' }).click()
  await page.locator('[data-size=session]').waitFor()
  await checkWidth()
  await page.reload()
  await page.locator('#report-tools [data-report=sizes][aria-current=page]').waitFor()
  await page.getByRole('button', { name: 'Back to canvas' }).click()
  await page.locator('[data-mode=overview]').waitFor()
})

test('report shortcuts and their return action use the selected project language', async () => {
  const { page, cwd, run, url } = await freshWorkspace()
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFixture(join(other, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(other, '.shift/board'), '# Other')
  const second = run('web', '--project', other, '--no-open')
  await page.goto(url)
  await page.getByRole('button', { name: 'English' }).click()
  await page.locator('#project-name button').click()
  await page.getByRole('option').filter({ hasText: 'other' }).click()
  await page.waitForURL(second.url)
  const button = page.locator('[data-report=journal]')
  await button.waitFor()
  assert.equal(await button.getAttribute('title'), 'Журнал')
  await button.click()
  const back = page.locator('#back-to-canvas')
  await back.waitFor()
  assert.equal(await back.textContent(), 'К полотну')
  await page.locator('#project-name button').click()
  await page.getByRole('option').filter({ hasNotText: 'other' }).click()
  await page.waitForURL(url)
  await page.locator('[data-mode=overview]').waitFor()
  assert.equal(await button.getAttribute('title'), 'Activity log')
})

test('a superseded return from a report never blocks the next return', async () => {
  const { page, url } = await freshWorkspace()
  await page.goto(url)
  await page.locator('[data-report=sizes]').click()
  const pending = Promise.withResolvers()
  await page.route('**/map?view=index', pending.resolve, { times: 1 })
  const back = page.locator('#back-to-canvas')
  await back.click()
  const first = await pending.promise
  await page.locator('[data-report=journal]').click()
  await page.locator('[data-report=journal][aria-current=page]').waitFor()
  assert.ok(await back.isEnabled())
  await back.click()
  await page.locator('[data-mode=overview]').waitFor()
  await page.locator('[data-column=cases] h2 button').click()
  const done = page.waitForResponse('**/map?view=index')
  await first.continue()
  await (await done).finished()
  await page.evaluate(() => new Promise(requestAnimationFrame))
  assert.equal(await page.locator('[data-tab=cases]').getAttribute('aria-selected'), 'true')
})

test('canvas controls fit inside the floating frames and leave the last row reachable', async () => {
  const { page, url } = await freshWorkspace()
  const shifts = Array.from({ length: 25 }, (_, i) => ({
    id: 's-' + (i + 1).toString(16).padStart(16, '0'),
    about: 'Продолжение ' + (i + 1),
  }))
  await page.route('**/history', route => route.fulfill({ json: shifts }))
  const rows = Array.from({ length: 25 }, (_, i) => ({ id: 'CASE-' + (i + 1), title: 'Проверка ' + (i + 1), status: 'To Do', revision: 1 }))
  await page.route('**/cases?view=board', route => route.fulfill({ json: rows }))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1536, height: 860 })
  await page.goto(url)
  const last = page.locator('[data-column=shifts]').getByText('s-1', { exact: true })
  await last.waitFor()
  const toolbar = page.getByRole('button', { name: 'Перемещать полотно' }).locator('..')
  for (const width of [1536, 1160]) {
    await page.setViewportSize({ width, height: 860 })
    for (const selector of ['#project-name button', '[data-report=sizes]', '[data-report=journal]', '#project-settings']) {
      const button = page.locator(selector)
      await button.hover()
      const gaps = await button.evaluate(node => {
        const child = node.getBoundingClientRect()
        const parent = node.parentElement.getBoundingClientRect()
        return [child.top - parent.top, parent.bottom - child.bottom, child.left - parent.left, parent.right - child.right]
      })
      assert.ok(Math.min(...gaps) >= 4, selector + ' ' + gaps)
      assert.ok(Math.abs(gaps[0] - gaps[1]) <= 1)
    }
    const dock = await toolbar.boundingBox()
    assert.ok(Math.abs(dock.x + dock.width / 2 - width / 2) < 1)
    assert.ok(860 - dock.y - dock.height < 30)
  }
  await page.getByRole('button', { name: 'Приблизить' }).click()
  const heading = page.locator('[data-column=shifts] h2').locator('..')
  const bounds = await heading.boundingBox()
  const bottom = await last.evaluate(node => {
    const viewport = node.closest('[data-column]').parentElement.parentElement.parentElement
    viewport.scrollTop = viewport.scrollHeight
    return viewport.getBoundingClientRect().bottom
  })
  assert.equal(bottom, page.viewportSize().height)
  const scrolled = await heading.boundingBox()
  assert.ok(Math.abs(bounds.y - scrolled.y) < 1)
  assert.ok(
    await heading.evaluate(node => {
      const paper = getComputedStyle(node, '::before')
      const row = node.getBoundingClientRect()
      const atTop = document.elementFromPoint(row.left + 5, row.top + 1)
      return node.contains(atTop) && paper.backgroundColor !== 'rgba(0, 0, 0, 0)'
    }),
  )
  const edge = await last.boundingBox()
  const dock = await toolbar.boundingBox()
  assert.ok(edge.y + edge.height < dock.y)
  await page.getByRole('button', { name: 'Вернуть полотно в центр' }).click()
  await page.locator('[data-column=cases] h2 button').click()
  await toolbar.waitFor({ state: 'hidden' })
  const cards = page.locator('[data-status="To Do"] .cards')
  const scroll = await cards.evaluate(node => {
    node.scrollTop = node.scrollHeight
    const item = node.lastElementChild.getBoundingClientRect()
    const box = node.getBoundingClientRect()
    return [node.scrollTop, box.left + node.clientWidth - item.right, box.bottom - item.bottom]
  })
  assert.ok(scroll[0] > 0 && scroll[1] >= 8 && scroll[2] >= 8, scroll.join(', '))
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.locator('[data-tab=shifts]').click()
  const caption = page.locator('[data-preview]').locator('strong').first()
  const back = page.getByRole('button', { name: 'Обзор', exact: true })
  const [a, b] = await Promise.all([back.boundingBox(), caption.boundingBox()])
  assert.ok(a.x + a.width <= b.x && Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 2)
  await back.click()
  await toolbar.waitFor()
})

test('journal search and session choice survive new reads, detail navigation and a phone layout', async () => {
  const { page, url, cwd } = await freshWorkspace()
  const session = 'first-test-session-00000012345678'
  const log = (host, role, path, text) =>
    archiveCall(join(cwd, '.shift/history.db'), {
      action: 'context-put',
      host,
      role,
      session,
      source: 'shift-read',
      kind: 'read',
      path,
      text,
    })
  await log('pi', 'main', 'one.md', 'Текст 1')
  await log('pi', 'worker', 'two.md', 'Текст 2')
  await log('omp', 'main', 'three.md', 'Текст 3')
  await page.goto(url)
  await page.locator('[data-report=journal]').click()
  const items = page.locator('.entry.context')
  await items.filter({ hasText: 'one.md' }).waitFor()
  assert.equal(await items.count(), 3)
  const filter = page.getByRole('searchbox', { name: 'Файл, раздел или сессия' })
  await filter.fill('first-test-session')
  assert.equal(await items.count(), 3)
  const selected = page.getByRole('button', { name: /pi \/ main/ }).filter({ hasText: session })
  await selected.click()
  assert.equal(await items.count(), 1)
  await filter.fill('one')
  await log('pi', 'main', 'another-one.md', 'Еще одно чтение')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await items.filter({ hasText: 'another-one.md' }).waitFor()
  assert.equal(await items.count(), 2)
  assert.ok(await filter.evaluate(node => node === document.activeElement))
  await items.filter({ hasText: 'another-one.md' }).click()
  await page.locator('article').getByText('Еще одно чтение').waitFor()
  await page.locator('.back').click()
  await items.first().waitFor()
  assert.equal(await filter.inputValue(), 'one')
  assert.equal(await selected.getAttribute('aria-pressed'), 'true')
  await page.setViewportSize({ width: 360, height: 680 })
  const pick = page.getByRole('combobox', { name: 'Сессии' })
  await pick.waitFor()
  assert.match(await pick.inputValue(), /pi.*main/)
  await log('pi', 'main', 'last-one.md', 'Последний файл')
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await items.filter({ hasText: 'last-one.md' }).waitFor()
  assert.match(await pick.inputValue(), /pi.*main/)
  await pick.selectOption({ index: 0 })
  await filter.fill('TWO')
  await items.filter({ hasText: 'two.md' }).waitFor()
  assert.equal(await items.count(), 1)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360)
})

test('a delayed project catalog cannot replace a newer canvas choice', async () => {
  const { page, url } = await freshWorkspace()
  await page.goto(url)
  await page.locator('[data-canvas]').waitFor()
  const next = Promise.withResolvers()
  await page.route('**/api/projects', next.resolve, { times: 1 })
  await page.locator('#project-name button').click()
  const route = await next.promise
  await page.keyboard.press('Escape')
  await page.locator('[data-page=cases]').click()
  await page.locator('.board').waitFor()
  const response = page.waitForResponse('**/api/projects')
  await route.continue()
  await (await response).finished()
  assert.equal(page.url(), url)
  assert.ok(await page.locator('.board').isVisible())
})

test('when a session drops out of the journal it cannot silently reapply its filter', async () => {
  const { page, url } = await freshWorkspace()
  const read = id => ({ id, kind: 'read', at: '2026-01-01T12:00:00Z', host: 'pi', role: 'main', session: id, path: id + '.md' })
  const a = read('first')
  const b = read('other')
  let entries = [a, b]
  await page.route('**/contexts', route => route.fulfill({ json: entries }))
  await page.goto(url)
  await page.locator('[data-report=journal]').click()
  const select = page.locator('#content button[aria-pressed]').filter({ has: page.locator('small', { hasText: 'first' }) })
  const items = page.locator('.entry.context')
  const refresh = async next => {
    entries = next
    const request = page.waitForResponse('**/contexts')
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await (await request).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  await select.click()
  assert.equal(await items.count(), 1)
  await refresh([b])
  await items.filter({ hasText: 'other.md' }).waitFor()
  await refresh([b, a])
  assert.equal(await items.count(), 2)
  assert.equal(await page.getByRole('button', { name: /Все сессии/ }).getAttribute('aria-pressed'), 'true')
})

test('window counts and skill notes use the archive and align with the first canvas row', async () => {
  const { page, url, cwd, run } = await freshWorkspace()
  const cli = fileURLToPath(new URL('../../../storage/cli.mjs', import.meta.url))
  const call = input =>
    JSON.parse(
      execFileSync(process.execPath, [cli, join(cwd, '.shift/history.db')], {
        env: { ...process.env, XDG_STATE_HOME: join(cwd, 'private') },
        encoding: 'utf8',
        input: JSON.stringify(input),
      }),
    )
  await mkdir(join(cwd, 'docs'))
  for (let n = 0; n < 24; n++) await writeFixture(join(cwd, 'docs', 'check-' + n + '.md'), '# Example')
  const channel = 'one'
  const file = join(cwd, 'check/SKILL.md')
  await mkdir(join(cwd, 'check'))
  await writeFile(file, '# Проверка\n\nСверьте результат.')
  const body = join(cwd, 'addition.json')
  await writeFile(body, JSON.stringify({ text: '# Проверка версии\n\nТекст общей пометки.' }))
  const plan = run('skill', file, '--from', body)
  run('skill', file, '--from', body, '--revision', plan.revision)
  const { skills } = await call({ action: 'skill-view', skills: [{ name: 'check', scope: 'global', file }] })
  const add = async (replacement, places = []) => {
    const fields = { settings: 'schema_version = 4', channel, origin: 'Main', id: 'new', replacement, places, detach: [] }
    const { revision } = await call({ ...fields, action: 'annotation-preview', skills })
    return call({ ...fields, action: 'annotation-save', revision, skills })
  }
  await add('# На карте\n\nОписание.')
  const path = '@skills/' + skills[0].key + '/SKILL.md'
  const note = await add('# Локальная проверка\n\nТекст проектной пометки.', [{ path }])
  const about = '---\ndescription: Сверили версию\nafter: native\n---'
  const id = await call({
    action: 'begin',
    key: 'checked',
    channel,
    about,
    files: { letter: 'Письмо', board: 'Доска', '#1': '# На карте', '#2': '# Локальная проверка' },
  })
  await call({ action: 'finish', id, state: 'complete', about, limit: 3 })
  const base = new URL('/api/project/' + new URL(url).searchParams.get('project') + '/', url)
  const get = part => page.request.get(base.href + part)
  assert.equal((await get('skills?file=other.md')).status(), 400)
  const data = await (await get('skills')).json()
  assert.deepEqual(
    data.rows?.map(row => row.id),
    ['G#1', note.id],
    JSON.stringify(data),
  )
  assert.ok(!JSON.stringify(data).includes(cwd) && !JSON.stringify(data).includes(skills[0].key))
  assert.ok(data.rows.every(row => !row.text && !row.review))
  const select = 'skills?id=%23' + note.id.slice(1) + '&revision=' + note.revision
  assert.equal((await get(select + '-old')).status(), 404)
  await page.setViewportSize({ width: 1920, height: 900 })
  await page.goto(url)
  const column = page.locator('[data-column=notes]')
  const shifts = page.locator('[data-column=shifts]')
  await column.getByText('Проверка версии', { exact: true }).waitFor()
  await shifts.getByText('2 новые').waitFor()
  for (const width of [1920, 1440, 1280, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    if (width >= 1440) assert.ok(await column.getByText('К навыкам').isVisible())
    const top = async element => (await element.locator('[data-index="0"]').first().boundingBox()).y
    assert.ok(Math.abs((await top(column)) - (await top(shifts))) < 2, 'Aligned at ' + width)
    assert.ok(await column.locator('.skill-selector').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Filter at ' + width)
  }
  await page.setViewportSize({ width: 1920, height: 900 })
  await shifts.getByText('2 новые').click()
  await page.locator('[data-preview] .retro-line').getByText('Локальная проверка').waitFor()
  await page
    .locator('[data-preview] summary')
    .getByText(/2 разные аннотации/)
    .waitFor()
  await page.locator('.back').click()
  assert.ok(
    await column.evaluate(node => {
      const viewport = node.closest('[data-row-scroll]')
      viewport.scrollTop = 200
      return viewport.scrollTop > 0
    }),
  )
  await column.getByRole('button', { name: 'К навыкам' }).click()
  assert.equal(await column.evaluate(node => node.closest('[data-row-scroll]').scrollTop), 0)
  await column.getByText('На карте', { exact: true }).waitFor({ state: 'hidden' })
  await column.getByText('Проверка версии', { exact: true }).click()
  const preview = page.locator('[data-preview]')
  await preview.getByText('Текст общей пометки.').waitFor()
  await preview.getByText('Все проекты').waitFor()
  await page.locator('[data-list-items=notes]').getByText('Локальная проверка', { exact: false }).click()
  await preview.getByText('Текст проектной пометки.').waitFor()
  await preview.getByText('Этот проект').waitFor()
  await page.locator('.back').click()
  await page.route('**/skills', route => route.fulfill({ status: 503, json: { error: 'Unavailable' } }), { times: 1 })
  await page.reload()
  await column.getByText('На карте', { exact: true }).waitFor()
  await column.getByRole('button', { name: 'К навыкам' }).click()
  await column.locator('h2 button').click()
  await page.locator('[data-section=notes]').getByText('Повторить').click()
  await preview.getByText('Текст общей пометки.').waitFor()
  await writeFile(file, '# Проверка\n\nНовая инструкция.')
  await page.locator('[data-list-items=notes]').getByText('Локальная проверка', { exact: false }).click()
  await preview.getByText(/подходит ли еще эта аннотация/).waitFor()
  assert.ok((await (await get('skills')).json()).rows.every(row => row.review))
  const moved = join(cwd, 'other.md')
  await rename(file, moved)
  await symlink(moved, file)
  assert.equal((await get(select)).status(), 404)
  assert.deepEqual((await (await get('skills')).json()).rows, [])
})
