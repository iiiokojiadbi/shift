import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { archiveCall } from '../../../runtime/archive/archive.mjs'
import { saveRecord, test, workspace } from './fixture.mjs'

test('context size opens before the count finishes and reuses only the active project and role', async () => {
  const { page, url, cwd, run } = await workspace()
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFile(join(other, '.shift/board.md'), '# Other')
  const second = run('web', '--project', other, '--no-open')
  const first = new URL(url).searchParams.get('project')
  const requests = []
  const hold = Promise.withResolvers()
  const update = Promise.withResolvers()
  const worker = Promise.withResolvers()
  await page.route('**/sizes?id=*', async route => {
    const path = route.request().url()
    const role = new URL(path).searchParams.get('id')
    const current = path.includes('/' + first + '/')
    const total = !current ? 444 : role === 'worker' ? 333 : requests.length ? 222 : 111
    requests.push(path)
    if (total === 111) await hold.promise
    if (total === 222) await update.promise
    if (total === 333) await worker.promise
    await route.fulfill({ json: { role, total, method: 'estimate', included: [], outside: [] } })
  })
  await page.goto(url)
  const sizes = page.locator('[data-page=sizes]')
  const loading = page.locator('#content [role=status][data-calculating]')
  const total = page.locator('#content h2 strong')
  const heading = async () => {
    const positions = []
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 800 })
      positions.push(
        await page.locator('#content h2').evaluate(node => {
          const range = document.createRange()
          range.selectNodeContents(node.firstChild)
          const { x, y } = range.getBoundingClientRect()
          return [x, y, node.parentElement.getBoundingClientRect().height]
        }),
      )
    }
    await page.setViewportSize({ width: 1440, height: 800 })
    return positions
  }
  const away = async () => {
    await page.locator('[data-page=cases]').click()
    await page.locator('.board').waitFor()
  }
  try {
    await sizes.click()
    await loading.waitFor()
    const initial = await heading()
    assert.equal(await sizes.getAttribute('aria-current'), 'true')
    await away()
    await sizes.click()
    await loading.waitFor()
    hold.resolve()
    await total.getByText('≈ 111').waitFor()
    assert.deepEqual(await heading(), initial)
    assert.equal(requests.length, 1)
    await away()
    await sizes.click()
    await loading.waitFor()
    assert.equal(await total.innerText(), '≈ 111')
    update.resolve()
    await total.getByText('≈ 222').waitFor()
    await page.getByText('Worker', { exact: true }).click()
    await loading.waitFor()
    assert.equal(await total.textContent(), '')
    assert.deepEqual(await heading(), initial)
    await page.locator('#projects button').click()
    await page.locator('.entry.project').filter({ hasText: 'other' }).click()
    await page.locator('.board').waitFor()
    assert.equal(page.url(), second.url)
    await sizes.click()
    await total.getByText('≈ 444').waitFor()
    const finished = page.waitForResponse('**/sizes?id=worker')
    worker.resolve()
    await (await finished).finished()
    assert.equal(await total.innerText(), '≈ 444')
    assert.equal(await loading.count(), 0)
  } finally {
    hold.resolve()
    update.resolve()
    worker.resolve()
  }
})

test('context size ignores counts started before a save for both roles', async () => {
  const { page, url, cwd } = await workspace()
  await writeFile(join(cwd, '.shift/USER.md'), '## Rules\n\n- One\n  Permanent')
  const before = { main: Promise.withResolvers(), worker: Promise.withResolvers() }
  const reply = (route, role, total) => route.fulfill({ json: { role, total, method: 'estimate', included: [], outside: [] } })
  for (const role of ['main', 'worker']) {
    const path = '**/sizes?id=' + role
    await page.route(path, route => reply(route, role, role === 'main' ? 222 : 333))
    await page.route(path, before[role].resolve, { times: 1 })
  }
  await page.goto(url)
  const sizes = page.locator('[data-page=sizes]')
  const total = page.locator('#content h2 strong')
  await sizes.click()
  const main = await before.main.promise
  await page.getByText('Worker', { exact: true }).click()
  const worker = await before.worker.promise
  await page.locator('[data-page=decisions]').click()
  await page.locator('[name=record] li').first().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' updated')
  await saveRecord(page)
  await sizes.click()
  await total.getByText('≈ 333').waitFor()
  await reply(worker, 'worker', 111)
  await page.getByText('Main', { exact: true }).click()
  await total.getByText('≈ 222').waitFor()
  const finished = page.waitForResponse('**/sizes?id=main')
  await reply(main, 'main', 111)
  await (await finished).finished()
  assert.equal(await total.innerText(), '≈ 222')
})

test('context size keeps a pending count when a save in the previous project finishes', async () => {
  const { page, url, cwd, run } = await workspace()
  run('case', 'create', 'Move me')
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFile(join(other, '.shift/board.md'), '# Other')
  run('web', '--project', other, '--no-open')
  const moved = Promise.withResolvers()
  const pending = Promise.withResolvers()
  let requests = 0
  await page.route('**/cases', moved.resolve, { times: 1 })
  await page.route('**/sizes?id=main', route => {
    if (++requests === 1) pending.resolve(route)
    else return route.fulfill({ status: 500, json: { error: 'Unexpected request' } })
  })
  await page.goto(url)
  await page.locator('.card').dragTo(page.locator('[data-status=Done]'))
  const save = await moved.promise
  const response = await save.fetch()
  assert.equal(response.status(), 200)
  await page.locator('#projects button').click()
  await page.locator('.entry.project').filter({ hasText: 'other' }).click()
  await page.locator('[data-page=sizes]').click()
  const count = await pending.promise
  const saved = page.waitForResponse('**/cases')
  await save.fulfill({ response })
  await (await saved).finished()
  await count.fulfill({ json: { role: 'main', total: 123, method: 'estimate', included: [], outside: [] } })
  await page.locator('#content [data-calculating]').waitFor({ state: 'hidden' })
  assert.equal(requests, 1)
  assert.equal(await page.locator('#content h2 strong').innerText(), '≈ 123')
})

test('context size offers a retry after a failed count and aligns bars across nested rows', async () => {
  const { page, url } = await workspace()
  await page.route('**/sizes?id=main', route => route.fulfill({ status: 500, json: { error: 'Unavailable' } }), { times: 1 })
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  await page.getByRole('button', { name: 'Повторить расчет' }).click()
  const session = page.locator('[data-size=session]')
  await session.waitFor()
  const tracks = page.locator('[data-size] > span[aria-hidden]')
  for (const width of [1440, 1024, 801, 640, 320]) {
    await page.setViewportSize({ width, height: 800 })
    const bars = await tracks.evaluateAll(nodes =>
      nodes.map(node => {
        const { left, right } = node.getBoundingClientRect()
        return [left, right]
      }),
    )
    assert.ok(bars.length > 2 && bars[0][1] > bars[0][0])
    for (const bar of bars) assert.deepEqual(bar, bars[0])
    const box = await session.boundingBox()
    const arrow = await session.locator('[aria-expanded] svg').boundingBox()
    const count = await session.locator('span:last-child').last().boundingBox()
    assert.ok(arrow.x >= box.x + 8)
    assert.ok(count.x + count.width <= box.x + box.width - 8)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
})

test('the size report distinguishes startup, overflow and full navigation and opens grouped files', async () => {
  const { page, url, cwd } = await workspace()
  await mkdir(join(cwd, 'docs'))
  await writeFile(join(cwd, '.shift/settings.toml'), '[docs]\ndirs=[]\nshadow=["docs"]\nstartup_tokens=64\nexclude=["docs/hidden.md"]')
  await writeFile(join(cwd, 'docs/hidden.md'), '## Hidden')
  await writeFile(join(cwd, 'docs/plain.txt'), 'A standalone note.')
  await writeFile(join(cwd, 'docs/invalid.md'), '\0')
  for (let i = 0; i < 12; i++) await writeFile(join(cwd, 'docs', 'guide-' + i + '.md'), '## Start\nUse this document.\n## Details')
  await page.goto(url)
  const response = page.waitForResponse(r => r.url().endsWith('/sizes?id=main'))
  await page.locator('[data-page=sizes]').click()
  const { documents } = await (await response).json()
  assert.equal(documents.rows.length, 14)
  assert.equal(documents.estimated, false)
  assert.ok(documents.reserveUsed > 0 && documents.reserveUsed <= 1000)
  assert.ok(documents.startup.tokens - documents.reserveUsed <= 64)
  assert.doesNotMatch(JSON.stringify(documents), /hidden|standalone|Details/)
  const view = page.locator('[data-budget]')
  await view.locator('[data-filter=sizeOverflow]').click()
  assert.equal(await view.locator('li').count(), documents.overflow)
  await view.locator('[data-filter=sizeUnavailable]').click()
  assert.match(await view.textContent(), /invalid.md/)
  assert.equal(await view.locator('li button').count(), 0)
  await view.locator('[data-filter=sizeEmpty]').click()
  assert.doesNotMatch(await view.textContent(), /invalid.md/)
  assert.match(await view.textContent(), /plain.txt/)
  assert.doesNotMatch(await view.textContent(), /guide-0.md/)
  for (const size of [documents.startup, documents.full])
    assert.ok(
      (await view.textContent()).includes(size.characters.toLocaleString('ru') + ' симв. · ' + size.tokens.toLocaleString('ru') + ' ток.'),
    )
  await page.setViewportSize({ width: 390, height: 850 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await view.getByText('docs/plain.txt', { exact: true }).click()
  assert.equal(await page.locator('#content textarea').first().inputValue(), 'A standalone note.')
})

test('a worker can preview built-in rules without reading the private owner file', async () => {
  const { page, url, cwd } = await workspace()
  await writeFile(join(cwd, 'USER.md'), '- Hidden project rule\n  Permanent')
  await writeFile(join(cwd, '.shift/settings.toml'), '[files]\nowner="USER.md"\nalways=["USER.md"]\n')
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  const view = page.locator('#content')
  await view.getByText('Worker', { exact: true }).click()
  await view.getByRole('button', { name: 'Открыть USER.md', exact: true }).click()
  await view.getByText(/Tell the main agent what you found/).waitFor()
  assert.doesNotMatch(await view.textContent(), /Hidden project rule/)
})

test('context size separates worker, previews and on-demand files and opens files beside the tree', async () => {
  const { page, url, cwd } = await workspace()
  await mkdir(join(cwd, 'docs'))
  await writeFile(join(cwd, 'docs/guide.md'), '## Example\n\nOnly visible on opening')
  await writeFile(join(cwd, '.shift/letter.md'), 'Private draft text')
  await writeFile(join(cwd, '.shift/USER.md'), '## Rules\n\n- Main only\n  Permanent main\n')
  await writeFile(
    join(cwd, '.shift/SHIFT.md'),
    '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n- `docs/extra.md` — Private\n<!-- /shift:docs -->\n',
  )
  await writeFile(join(cwd, 'docs/extra.md'), 'Only for main')
  await writeFile(join(cwd, '.shift/settings.toml'), '[files]\nalways=["docs/extra.md"]\n')
  await page.goto(url)
  const view = page.locator('#content')
  const result = page.waitForResponse(r => r.url().endsWith('/sizes?id=main'))
  await page.locator('[data-page=sizes]').click()
  const tree = await (await result).json()
  assert.equal(tree.method, 'o200k_base')
  assert.equal(
    tree.total,
    tree.included.reduce((n, row) => n + row.tokens, 0),
  )
  assert.doesNotMatch(JSON.stringify(tree), /Private draft|Only visible|Main only/)
  await view.locator('[data-size=missing]').waitFor()
  const open = name => view.getByRole('button', { name: `Открыть ${name}`, exact: true })
  const toggle = name => view.getByRole('button', { name, exact: true }).click()
  await toggle('SHIFT.md')
  await toggle('Карта документации и знаний')
  await toggle('Документация')
  await open('docs/guide.md').waitFor()
  assert.equal(await open('docs/guide.md').evaluate(el => getComputedStyle(el).borderWidth), '0px')
  await open('docs/guide.md').click()
  await view.getByText('Only visible on opening').first().waitFor()
  await view.locator('.back').click()
  await open('docs/guide.md').waitFor()
  await open('BOARD.md').click()
  await view.getByText('Project').waitFor()
  await view.locator('.back').click()
  await view.getByText('Worker', { exact: true }).click()
  await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
  assert.equal(await view.locator('[data-size=continuation]').count(), 0)
  await open('USER.md').click()
  await view.getByText('none', { exact: true }).waitFor()
  assert.doesNotMatch(await view.textContent(), /Main only/)
  await view.locator('.back').click()
  await open('SHIFT.md').click()
  await view.getByText('docs/guide.md', { exact: true }).waitFor()
  assert.doesNotMatch(await view.textContent(), /extra.md/)
  await view.getByText('docs/guide.md', { exact: true }).click()
  await view.getByText('Only visible on opening').first().waitFor()
  await view.locator('.back').click()
  await toggle('Доступны по запросу')
  await toggle('Документация')
  await open('docs/guide.md').waitFor()
  await page.setViewportSize({ width: 390, height: 850 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test('letter estimates open the last completion and handle archived letters expiring while the report is visible', async () => {
  const { page, url, cwd } = await workspace()
  const db = join(cwd, '.shift/history.db')
  const add = key => archiveCall(db, { action: 'begin', key, about: key, files: { 'board.md': 'BOARD', 'letter.md': key } })
  const latest = await add('Last completed')
  const prior = await add('Completed earlier')
  for (const id of [prior, latest]) await archiveCall(db, { action: 'finish', id, state: 'complete', about: 'Completed', limit: 10 })
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  await page.locator('[data-size=estimate] [aria-label]').click()
  await page.locator('#content').getByText('Last completed', { exact: true }).waitFor()
  await page.locator('.back').click()
  await page.locator('[data-size=saved] button').click()
  const arrow = page.getByRole('button', { name: `Открыть ${latest}`, exact: true })
  await arrow.waitFor()
  await archiveCall(db, { action: 'delete', id: latest })
  const failed = page.waitForResponse(r => r.url().endsWith('/history?id=' + latest + '&view=letter'))
  await arrow.click()
  assert.deepEqual(await (await failed).json(), { error: 'Unknown shift' })
  await page
    .locator('#error')
    .getByText(/Не удалось открыть сдвиг/)
    .waitFor()
})
