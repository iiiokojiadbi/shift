import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFixture } from '../../../core/test/project-fixture.ts'
import { archiveCall } from '../../../storage/archive.mjs'
import { saveRecord, test, workspace } from './fixture.mjs'

test('context size opens before the count finishes and reuses only the active project and role', async () => {
  const { page, url, cwd, run } = await workspace({ section: 'home' })
  const other = join(cwd, 'other')
  await mkdir(join(other, '.shift'), { recursive: true })
  await writeFixture(join(other, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(other, '.shift/board'), '# Other')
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
  const sizes = page.locator('[data-report=sizes]')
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
    await page.locator('#back-to-canvas').click()
    await page.locator('[data-canvas]').waitFor()
  }
  try {
    await sizes.click()
    await loading.waitFor()
    const initial = await heading()
    assert.equal(await sizes.getAttribute('aria-current'), 'page')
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
    await page.locator('#project-name button').click()
    await page.getByRole('option').filter({ hasText: 'other' }).click()
    await page.locator('[data-canvas]').waitFor()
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
  const { page, url, cwd } = await workspace({ section: 'home' })
  await writeFixture(join(cwd, '.shift/decisions'), '## Rules\n\n- One\n  Permanent')
  const before = { main: Promise.withResolvers(), worker: Promise.withResolvers() }
  const reply = (route, role, total) => route.fulfill({ json: { role, total, method: 'estimate', included: [], outside: [] } })
  for (const role of ['main', 'worker']) {
    const path = '**/sizes?id=' + role
    await page.route(path, route => reply(route, role, role === 'main' ? 222 : 333))
    await page.route(path, before[role].resolve, { times: 1 })
  }
  await page.goto(url)
  const sizes = page.locator('[data-report=sizes]')
  const total = page.locator('#content h2 strong')
  await sizes.click()
  const main = await before.main.promise
  await page.getByText('Worker', { exact: true }).click()
  const worker = await before.worker.promise
  await page.locator('#back-to-canvas').click()
  await page.locator('[data-page=decisions]').click()
  await page.locator('[name=record] li').first().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' updated')
  await saveRecord(page)
  await page.locator('#back-to-canvas').click()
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
  await writeFixture(join(other, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(other, '.shift/board'), '# Other')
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
  await page.locator('#project-name button').click()
  await page.getByRole('option').filter({ hasText: 'other' }).click()
  await page.locator('[data-canvas]').waitFor()
  await page.locator('[data-report=sizes]').click()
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
  const { page, url } = await workspace({ section: 'home' })
  await page.route('**/sizes?id=main', route => route.fulfill({ status: 500, json: { error: 'Unavailable' } }), { times: 1 })
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto(url)
  await page.locator('[data-report=sizes]').click()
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
  const { page, url, cwd } = await workspace({ section: 'home' })
  await mkdir(join(cwd, 'docs'))
  const settings = 'schema_version = 4\n[docs]\nsources=["docs"]\nstartup_tokens=64\nexclude=["docs/hidden.md"]'
  await writeFixture(join(cwd, '.shift/settings.toml'), settings)
  const call = fields => archiveCall(join(cwd, '.shift/history.db'), fields)
  const mark = { settings, id: 'new', replacement: 'Check the archived entries. '.repeat(8), places: [], detach: [] }
  const { revision } = await call({ ...mark, action: 'annotation-preview' })
  await call({ ...mark, action: 'annotation-save', revision })
  await writeFixture(join(cwd, 'docs/hidden.md'), '## Hidden')
  await writeFixture(join(cwd, 'docs/plain.txt'), 'A standalone note.')
  await writeFixture(join(cwd, 'docs/invalid.md'), '\0')
  for (let i = 0; i < 12; i++) await writeFixture(join(cwd, 'docs', 'guide-' + i + '.md'), '## Start\nUse this document.\n## Details')
  await page.goto(url)
  const response = page.waitForResponse(r => r.url().endsWith('/sizes?id=main'))
  await page.locator('[data-report=sizes]').click()
  const { documents } = await (await response).json()
  assert.equal(documents.rows.length, 14)
  assert.equal(documents.estimated, false)
  assert.ok(documents.reserveUsed > 0 && documents.reserveUsed <= 1000)
  assert.ok(documents.startup.tokens - documents.reserveUsed <= 64)
  assert.doesNotMatch(JSON.stringify(documents), /hidden|standalone|Details/)
  const view = page.locator('[data-budget]')
  assert.equal(documents.omittedRows, 1)
  await view.getByText('Скрыто строк аннотаций, ручных путей и ресурсов · 1', { exact: true }).waitFor()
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

test('a worker sees instructions but not a private owner file in the size tree', async () => {
  const { page, url, cwd } = await workspace({ section: 'home' })
  await writeFixture(join(cwd, 'USER.md'), '- Hidden project rule\n  Permanent')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[files]\nalways=["USER.md"]\n')
  await page.goto(url)
  await page.locator('[data-report=sizes]').click()
  const view = page.locator('#content')
  const response = page.waitForResponse('**/sizes?id=worker')
  await view.getByText('Worker', { exact: true }).click()
  const tree = await (await response).json()
  assert.ok(tree.included[0].children.some(row => row.kind === 'doctrine' && row.tokens > 0))
  assert.doesNotMatch(JSON.stringify(tree), /USER.md|Hidden project rule/)
})

test('context size separates worker, previews and on-demand files and opens files beside the tree', async () => {
  const { page, url, cwd } = await workspace({ section: 'home' })
  await mkdir(join(cwd, 'docs'))
  await writeFixture(join(cwd, 'docs/guide.md'), '## Example\n\nOnly visible on opening')
  await writeFixture(join(cwd, '.shift/letter'), 'Private draft text')
  await writeFixture(join(cwd, '.shift/decisions'), '## Rules\n\n- Main only\n  Permanent main\n')
  await writeFixture(
    join(cwd, '.shift/map'),
    '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n- `docs/extra.md` — Private\n<!-- /shift:docs -->\n',
  )
  await writeFixture(join(cwd, 'docs/extra.md'), 'Only for main')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[files]\nalways=["docs/extra.md"]\n')
  await page.goto(url)
  const view = page.locator('#content')
  const result = page.waitForResponse(r => r.url().endsWith('/sizes?id=main'))
  await page.locator('[data-report=sizes]').click()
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
  await toggle('map')
  await toggle('Карта документации и знаний')
  await toggle('Документация')
  await open('docs/guide.md').waitFor()
  assert.equal(await open('docs/guide.md').evaluate(el => getComputedStyle(el).borderWidth), '0px')
  await open('docs/guide.md').click()
  await view.getByText('Only visible on opening').first().waitFor()
  await view.locator('.back').click()
  await open('docs/guide.md').waitFor()
  await open('board').click()
  await view.getByText('Project').waitFor()
  await view.locator('.back').click()
  await view.getByText('Worker', { exact: true }).click()
  await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
  assert.equal(await view.locator('[data-size=continuation]').count(), 0)
  await open('decisions').click()
  await view.getByText('none', { exact: true }).waitFor()
  assert.doesNotMatch(await view.textContent(), /Main only/)
  await view.locator('.back').click()
  await open('map').click()
  await view.getByText('guide.md', { exact: true }).waitFor()
  assert.doesNotMatch(await view.textContent(), /extra.md/)
  await view.getByText('guide.md', { exact: true }).click()
  await view.getByText('Only visible on opening').first().waitFor()
  await view.locator('.back').click()
  await toggle('Доступны по запросу')
  await toggle('Документация')
  await open('docs/guide.md').waitFor()
  await page.setViewportSize({ width: 390, height: 850 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test('the size map opens the right whole document across identical filenames', async () => {
  const { cwd, page, url } = await workspace({ section: 'home' })
  const source = folder => `# Run

## Alpha

### Check

${folder}-A

## Bravo

### Check

${folder}-B

## Last

Stop.
`
  const file = folder => `docs/${folder}/run.md`
  for (const folder of ['one', 'two']) {
    await mkdir(join(cwd, 'docs', folder), { recursive: true })
    await writeFixture(join(cwd, file(folder)), source(folder))
  }
  const settings = join(cwd, '.shift/settings.toml')
  const shared = 'schema_version = 4\n[docs]\nsources=["docs"]\n'
  await writeFixture(settings, shared)
  await page.goto(url)
  await page.locator('[data-report=sizes]').click()
  const view = page.locator('#content')
  const button = name => view.getByRole('button', { name, exact: true })
  const preview = () => button('Открыть map').click()
  const back = () => view.locator('.back').click()
  const open = async (label, index) => {
    const response = page.waitForResponse(r => r.url().includes('document?id='))
    await button(label).nth(index).click()
    const result = await response
    assert.equal(result.status(), 200)
    return new URL(result.url())
  }
  await preview()
  const first = await open('run.md', 0)
  assert.equal(first.searchParams.get('id'), file('one'))
  await view.getByText('one-A', { exact: true }).waitFor()
  assert.match(await view.innerText(), /one-B/)
  await back()
  await preview()
  assert.equal(await button(/^[a-z]+\d* Check$/).count(), 0)
  const main = await open('run.md', 1)
  assert.equal(main.searchParams.get('id'), file('two'))
  assert.equal(main.searchParams.get('view'), 'edit')
  const field = view.locator('[name=record]')
  await field.getByText('two-B', { exact: true }).click()
  assert.match(await field.innerText(), /two-A[\s\S]*Stop/)
  await page.keyboard.press('End')
  await page.keyboard.insertText(' updated')
  await saveRecord(page)
  await field.locator('h3').last().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' again')
  await saveRecord(page)
  assert.match(await field.innerText(), /two-A[\s\S]*Stop/)
  const updated = source('two').replace('### Check\n\ntwo-B', '### Check again\n\ntwo-B updated')
  assert.equal(await readFile(join(cwd, file('two')), 'utf8'), updated)
  assert.equal(await readFile(join(cwd, file('one')), 'utf8'), source('one'))
  const wrong = new URL(main)
  wrong.searchParams.set('id', file('one'))
  assert.equal((await fetch(wrong)).status, 400)
  await back()
  await view.getByText('Worker', { exact: true }).click()
  await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
  await preview()
  const worker = await open('run.md', 1)
  assert.equal(worker.searchParams.get('view'), 'worker')
  await view.getByText('two-A', { exact: true }).waitFor()
  assert.equal(await field.count(), 0)
  assert.match(await view.innerText(), /two-B updated[\s\S]*Stop/)
  assert.doesNotMatch(await view.innerText(), /one-A/)
  await back()
  await writeFixture(join(cwd, file('two')), updated.replace('## Alpha', '## Changed'))
  assert.equal((await fetch(worker)).status, 200)
  await writeFixture(settings, `${shared}[files]\nalways=["${file('one')}"]\n`)
  first.searchParams.set('view', 'worker')
  assert.equal((await fetch(first)).status, 400)
  const filtered = page.waitForResponse('**/map?view=worker')
  await preview()
  assert.doesNotMatch(await (await filtered).text(), /docs\/one/)
  await button('run.md').waitFor()
  assert.equal(await button('run.md').count(), 1)
  await back()
  await button('Открыть map').waitFor()
})

test('saving an addressed excerpt keeps a passage ending on the blank line before the next section', async () => {
  const { cwd, page, url } = await workspace({ section: 'map' })
  const file = 'guide.md'
  await writeFixture(join(cwd, file), '## A\n\nIntro\n\nA sufficiently long unique passage.\n\n## B\n\nSibling.')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  await call({ action: 'shadow-write', revision, section: 'Passage', lines: '5-6', text: 'Read this part' })
  await page.goto(url)
  const view = page.locator('#content')
  await view.getByRole('button', { name: 'A', exact: true }).click()
  const note = view.locator('[data-shadow-hints]').getByText('Read this part')
  await note.waitFor()
  await view.getByText('Intro', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' changed')
  await saveRecord(page)
  await note.waitFor()
  assert.doesNotMatch(await view.innerText(), /Sibling/)
})

test('both size previews open the live annotation by ID without parsing its title', async () => {
  const { cwd, url, page } = await workspace({ section: 'home' })
  const request = { settings: 'schema_version = 4', id: 'new', replacement: 'A → B\n\nOpen the right record.', places: [], detach: [] }
  const call = fields => archiveCall(join(cwd, '.shift/history.db'), fields)
  const { revision } = await call({ ...request, action: 'annotation-preview' })
  await call({ ...request, action: 'annotation-save', revision })
  await page.goto(url)
  await page.locator('[data-report=sizes]').click()
  const content = page.locator('#content')
  for (const role of ['main', 'worker']) {
    if (role === 'worker') await content.getByText('Worker', { exact: true }).click()
    await content.getByRole('button', { name: 'Открыть map', exact: true }).click()
    await content.getByRole('button', { name: '#1', exact: true }).click()
    await content.getByText('Open the right record.', { exact: true }).waitFor()
    await page.locator('[data-report=sizes]').click()
  }
})

test('letter estimates open the last completion and handle archived letters expiring while the report is visible', async () => {
  const { page, url, cwd } = await workspace({ section: 'home' })
  const db = join(cwd, '.shift/history.db')
  const add = key =>
    archiveCall(db, { action: 'begin', key, about: `---\ndescription: ${key}\nafter: wait\n---`, files: { board: 'BOARD', letter: key } })
  const latest = await add('Last completed')
  const prior = await add('Completed earlier')
  for (const id of [prior, latest])
    await archiveCall(db, { action: 'finish', id, state: 'complete', about: '---\ndescription: Completed\nafter: wait\n---', limit: 10 })
  await page.goto(url)
  await page.locator('[data-report=sizes]').click()
  await page.locator('[data-size=estimate] [aria-label]').click()
  await page.locator('#content').getByText('Last completed', { exact: true }).waitFor()
  await page.locator('.back').click()
  await page.locator('[data-size=saved] button').click()
  const arrow = page.getByRole('button', { name: 'Открыть s-1', exact: true })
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
