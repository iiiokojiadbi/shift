import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readFixture, writeFixture } from '../../../core/test/project-fixture.ts'
import { archiveCall } from '../../../storage/archive.mjs'
import { saveRecord, test, workspace } from './fixture.mjs'

test('context size opens before the count finishes and reuses only the active project and role', async () => {
  const { page, url, cwd, run } = await workspace()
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
  await writeFixture(join(cwd, '.shift/decisions'), '## Rules\n\n- One\n  Permanent')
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
  await writeFixture(
    join(cwd, '.shift/settings.toml'),
    'schema_version = 4\n[docs]\nsources=["docs"]\nstartup_tokens=64\nexclude=["docs/hidden.md"]',
  )
  await writeFixture(join(cwd, 'docs/hidden.md'), '## Hidden')
  await writeFixture(join(cwd, 'docs/plain.txt'), 'A standalone note.')
  await writeFixture(join(cwd, 'docs/invalid.md'), '\0')
  for (let i = 0; i < 12; i++) await writeFixture(join(cwd, 'docs', 'guide-' + i + '.md'), '## Start\nUse this document.\n## Details')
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

test('a worker sees instructions but not a private owner file in the size tree', async () => {
  const { page, url, cwd } = await workspace()
  await writeFixture(join(cwd, 'USER.md'), '- Hidden project rule\n  Permanent')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[files]\nalways=["USER.md"]\n')
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  const view = page.locator('#content')
  const response = page.waitForResponse('**/sizes?id=worker')
  await view.getByText('Worker', { exact: true }).click()
  const tree = await (await response).json()
  assert.ok(tree.included[0].children.some(row => row.kind === 'doctrine' && row.tokens > 0))
  assert.doesNotMatch(JSON.stringify(tree), /USER.md|Hidden project rule/)
})

test('context size separates worker, previews and on-demand files and opens files beside the tree', async () => {
  const { page, url, cwd } = await workspace()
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

test(`session map opens named knowledge and related topics in the current map`, async () => {
  const { cwd, page, run, url } = await workspace()
  const path = '.shift/knowledge/experience-a.md → b.md'
  const other = '.shift/knowledge/experience-a → b.md.md'
  const topic = 'Verify → receipt'
  const name = 'experience:a.md → b'
  const doc = 'docs/release.md'
  await mkdir(join(cwd, '.shift/knowledge'))
  await mkdir(join(cwd, 'docs'))
  await writeFixture(join(cwd, doc), '## Publish\nProcedure')
  await writeFixture(
    join(cwd, path),
    `# Deploy\n\n## Deploy\n\nShip.\n\n## ${topic}\n\nRead the receipt.\n\n## Rollback\n\nOnly in the full record.`,
  )
  await writeFixture(join(cwd, other), `# Other\n\n## ${topic}\n\nWrong record.`)
  await writeFixture(join(cwd, 'private.md'), 'Main only')
  await writeFixture(join(cwd, '.shift/settings.toml'), `schema_version = 4\n[files]\nalways=["private.md"]\n[docs]\nsources=["docs"]\n`)
  await writeFixture(
    join(cwd, '.shift/map'),
    `# Map\n<!-- shift:docs — generated -->\n## Documents\n- \`${doc}\`\n\n  - Publish\n\n## Knowledge\n- \`${path}\` — Deploy\n\n  - Deploy\n  - ${topic}\n  - Rollback\n- \`${other}\` — Other\n\n  - ${topic}\n<!-- /shift:docs -->\n`,
  )
  const edge = run('link', name, topic, doc, 'Publish')
  const labelForDoc = '← docs/release.md → Publish · ' + edge.id
  await writeFixture(join(cwd, '.shift/knowledge/runbook-publish.md'), '## Release\n\nBegin here.')
  run('link', name, topic, 'runbook:publish', 'Release')
  await page.goto(url)
  const view = page.locator('#content')
  const button = name => view.getByRole('button', { name, exact: true })
  await page.locator('[data-page=map]').click()
  await button(labelForDoc).click()
  await view.getByText('Procedure', { exact: true }).waitFor()
  await view.locator('.back').click()
  await button('↳ ' + name + ' → ' + topic).click()
  await view.getByText('Read the receipt.', { exact: true }).waitFor()
  assert.doesNotMatch(await view.innerText(), /Only in the full record/)
  await page.locator('[data-page=sizes]').click()
  for (const role of ['Main', 'Worker']) {
    if (role === 'Worker') {
      await view.getByText(role, { exact: true }).click()
      await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
    }
    await button('Открыть map').click()
    const linked = page.waitForResponse(r => r.url().includes('&link='))
    await button(labelForDoc).click()
    const address = new URL((await linked).url())
    await view.getByText('Procedure', { exact: true }).first().waitFor()
    address.searchParams.set('heading', 'Other')
    assert.equal((await fetch(address)).status, 400)
    await view.locator('.back').click()
    for (const label of [name, /^[a-z]+\d* Verify → receipt$/, `↳ ${name} → ${topic}`]) {
      await button('Открыть map').click()
      await button(name).waitFor()
      assert.equal((await view.innerText()).includes('private.md'), role === 'Main')
      if (label === topic || label instanceof RegExp)
        await view
          .locator('li', { has: page.getByRole('button', { name, exact: true }) })
          .getByRole('button', { name: label, exact: true })
          .click()
      else await button(label).click()
      await view.getByText('Read the receipt.', { exact: true }).first().waitFor()
      assert.equal((await view.innerText()).includes('Only in the full record.'), label === name)
      await view.locator('.back').click()
    }
    await button('Открыть map').click()
    const response = page.waitForResponse(r => r.url().includes('document?id='))
    await button(/^[a-z]+\d* Deploy$/).click()
    await view.getByText('Ship.', { exact: true }).first().waitFor()
    assert.doesNotMatch(await view.innerText(), /Only in the full record|Read the receipt/)
    const request = new URL((await response).url())
    assert.equal(request.searchParams.get('view'), role === 'Main' ? 'edit' : 'worker')
    request.searchParams.set('address', '9999z')
    assert.equal((await fetch(request)).status, 400)
    await view.locator('.back').click()
  }
})

test('the size map opens the right whole document across identical filenames', async () => {
  const { cwd, page, url } = await workspace()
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
  await page.locator('[data-page=sizes]').click()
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
  const { cwd, page, url } = await workspace()
  const file = 'guide.md'
  await writeFixture(join(cwd, file), '## A\n\nIntro\n\nA sufficiently long unique passage.\n\n## B\n\nSibling.')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  await call({ action: 'shadow-write', revision, section: 'Passage', lines: '5-6', text: 'Read this part' })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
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

test('literal arrows keep knowledge topics flat and a colliding label cannot open the other record', async () => {
  const { cwd, page, run, url } = await workspace()
  const file = '.shift/knowledge/experience-a → b.md'
  await mkdir(join(cwd, '.shift/knowledge'))
  await mkdir(join(cwd, 'docs'))
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  await writeFixture(join(cwd, 'docs/release.md'), '## Publish\nProcedure')
  await writeFixture(
    join(cwd, file),
    '# Top\n## Start\n<!-- shift:summary - a Verify -->\n## Branch\\\n# Top → Branch\\\n## Check ##\n\nRight record.\n\n## Verify\n\nOne destination.',
  )
  await writeFixture(join(cwd, '.shift/knowledge/experience-a.md'), '# Other\n## b → Check ##\n\nWrong record.')
  await writeFixture(join(cwd, '.shift/knowledge/runbook-publish.md'), '## Release\n\nBegin here.')
  for (const topic of ['Check ##', 'Verify']) run('link', 'experience:a → b', topic, 'runbook:publish', 'Release')
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  const view = page.locator('#content')
  const button = name => view.getByRole('button', { name, exact: true })
  const collision = '↳ experience:a → b → Check ##'
  for (const role of ['Main', 'Worker']) {
    if (role === 'Worker') {
      await view.getByText(role, { exact: true }).click()
      await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
    }
    for (const [label, expected] of [
      [/^[a-z]+\d* Check ##$/, 'Right record.'],
      ['↳ experience:a → b → Verify', 'One destination.'],
    ]) {
      await button('Открыть map').click()
      await button(label).waitFor()
      assert.ok((await view.innerText()).includes(collision))
      assert.equal(await button(/^[a-z]+\d* Verify$/).count(), 1)
      assert.equal(await button(collision).count(), 0)
      await button(label).click()
      await view.getByText(expected, { exact: true }).waitFor()
      assert.doesNotMatch(await view.innerText(), /Wrong record/)
      await view.locator('.back').click()
    }
  }
})

test('only saved links open knowledge, even after a literal backslash or an identical document summary', async () => {
  const { cwd, page, run, url } = await workspace()
  await mkdir(join(cwd, '.shift/knowledge'))
  const book = '.shift/knowledge/runbook-deploy.md'
  const file = '.shift/knowledge/experience-deploy.md'
  await writeFixture(join(cwd, book), '# Release\n\n## Directory C:\\\n\nChoose a folder.')
  await writeFixture(join(cwd, file), '# Checklists\n\n## Check\n\nVerify receipt.')
  await writeFixture(join(cwd, 'manual.md'), '## Start\n\nSee details.\n\n## Keep\n\nRetain this heading.')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md"]\n')
  const call = input => archiveCall(join(cwd, '.shift/history.db'), { file: 'manual.md', ...input })
  const { revision } = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  const arrow = '↳ experience:deploy → Check'
  const saved = await call({ action: 'shadow-write', revision, text: arrow })
  run('link', 'experience:deploy', 'Check', 'runbook:deploy', 'Directory C:\\')
  await page.goto(url)
  const view = page.locator('#content')
  const button = name => view.getByRole('button', { name, exact: true })
  await page.locator('[data-page=map]').click()
  await button('↳ experience:deploy → Check').click()
  await view.getByText('Verify receipt.', { exact: true }).waitFor()
  await page.locator('[data-page=sizes]').click()
  for (const role of ['Main', 'Worker']) {
    if (role === 'Worker') {
      await view.getByText(role, { exact: true }).click()
      await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
    }
    await button('Открыть map').click()
    await button('experience:deploy').waitFor()
    assert.equal((await view.innerText()).split(arrow).length, 3)
    assert.equal(await button(arrow).count(), 1)
    await view
      .locator('li', { has: page.getByRole('button', { name: /Directory C:/ }) })
      .getByRole('button', { name: arrow })
      .click()
    await view.getByText('Verify receipt.', { exact: true }).waitFor()
    await view.locator('.back').click()
  }
  await call({ action: 'shadow-write', revision: saved.revision, text: '' })
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  for (const role of ['Main', 'Worker']) {
    await view.getByText(role, { exact: true }).click()
    await button('Открыть map').click()
    await button(arrow).waitFor()
    assert.equal((await view.innerText()).split(arrow).length, 2)
    await button(arrow).click()
    await view.getByText('Verify receipt.', { exact: true }).waitFor()
    await view.locator('.back').click()
    await button('Открыть map').click()
    await button(/Directory C:\\$/).click()
    await view.getByText('Choose a folder.', { exact: true }).waitFor()
    await view.locator('.back').click()
  }
})

for (const mode of ['LF', 'CRLF']) {
  test(`session map distinguishes a legacy header delimiter from a shorter key in ${mode}`, async () => {
    const { cwd, page, url } = await workspace()
    const files = ['knowledge/experience-a.md', 'knowledge/experience-a.md` — b.md', 'knowledge/experience-a.md%60 — b.md']
    const names = ['experience:a', 'experience:a.md%60 — b', 'experience:a.md%2560 — b']
    await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md"]')
    await writeFixture(join(cwd, 'manual.md'), '# Start')
    const legacy = files.map(file => `- \`.shift/${file}\` — Example\n\n  - Check\n  - Other`).join('\n\n')
    const map = `# Map\n<!-- shift:docs — generated -->\n## Documents\n- \`manual.md\`\n## Knowledge\n${legacy}\n<!-- /shift:docs -->\n`
    await writeFixture(join(cwd, '.shift/map'), mode === 'CRLF' ? map.replaceAll('\n', '\r\n') : map)
    await archiveCall(join(cwd, '.shift/history.db'), {
      action: 'working-write',
      changes: Object.fromEntries(
        names.map((name, i) => [name, { text: `# Example\n\n## Check\n\nRecord ${i}.\n\n## Other\n\nSibling.` }]),
      ),
    })
    await page.goto(url)
    await page.locator('[data-page=sizes]').click()
    const view = page.locator('#content')
    for (const role of ['Main', 'Worker']) {
      if (role === 'Worker') {
        await view.getByText(role, { exact: true }).click()
        await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
      }
      for (const [i, name] of names.entries()) {
        await view.getByRole('button', { name: 'Открыть map' }).click()
        const entry = view.locator('li', { has: page.getByRole('button', { name, exact: true }) })
        await entry.getByRole('button', { name: /^[a-z]+\d* Check$/, exact: true }).click()
        await view.getByText(`Record ${i}.`, { exact: true }).waitFor()
        assert.doesNotMatch(await view.innerText(), /Sibling\./)
        await view.locator('.back').click()
      }
    }
  })
}

test(`session map opens escaped archive keys and keeps Markdown labels literal in the current map`, async () => {
  const { cwd, page, run, url } = await workspace()
  const file = 'knowledge/experience-api:v2.md'
  const shared = '.shift/knowledge/experience-build.md'
  const topics = ['Check', '**Check**']
  await mkdir(join(cwd, '.shift/knowledge'))
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md"]')
  await writeFixture(join(cwd, 'manual.md'), '## Start\nProcedure')
  await writeFixture(join(cwd, shared), '## Check\n\nFirst topic.\n\n## **Check**\n\nSecond topic.')
  await writeFixture(
    join(cwd, '.shift/map'),
    `# Map\n<!-- shift:docs — generated -->\n## Documents\n- \`manual.md\`\n  - Start\n## Knowledge\n- \`.shift/${file}\`\n  - API\n  - Other\n- \`${shared}\`\n  - Check\n  - **Check**\n<!-- /shift:docs -->\n`,
  )
  await archiveCall(join(cwd, '.shift/history.db'), {
    action: 'working-write',
    changes: {
      'experience:api%3av2': { text: '---\nkind: experience\nabout: Legacy\n---\n## API\n\nArchive record.\n\n## Other\n\nSibling.' },
    },
  })
  await writeFixture(join(cwd, '.shift/knowledge/runbook-publish.md'), '## Release\n\nBegin here.')
  for (const topic of topics) run('link', 'experience:build', topic, 'runbook:publish', 'Release')
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  const view = page.locator('#content')
  const button = name => view.getByRole('button', { name, exact: true })
  const preview = () => button('Открыть map').click()
  for (const label of ['experience:api%3av2', /^[a-z]+\d* API$/]) {
    await preview()
    await button(label).click()
    await view.getByText('Archive record.', { exact: true }).waitFor()
    assert.equal((await view.innerText()).includes('Sibling.'), label === 'experience:api%3av2')
    await view.locator('.back').click()
  }
  for (const role of ['Main', 'Worker']) {
    if (role === 'Worker') {
      await view.getByText(role, { exact: true }).click()
      await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
    }
    for (const [i, topic] of topics.entries()) {
      await preview()
      await button(`↳ experience:build → ${topic}`).waitFor()
      if (role === 'Worker') assert.doesNotMatch(await view.innerText(), /experience:api/)
      await button(`↳ experience:build → ${topic}`).click()
      await view.getByText(i ? 'Second topic.' : 'First topic.', { exact: true }).waitFor()
      await view.locator('.back').click()
    }
  }
})

test('only distinct addresses can select repeated topics in the original session map', async () => {
  const { cwd, page, url } = await workspace()
  await mkdir(join(cwd, '.shift/knowledge'))
  const file = join(cwd, '.shift/knowledge/experience-repeat.md')
  await writeFixture(file, '# One\n## Check\nFirst.\n## Check\nSecond.\n# Two\n## Read\nThird.\n# Three\n## Read\nFourth.')
  await writeFixture(join(cwd, 'manual.md'), '# Instructions')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md"]\n')
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  const view = page.locator('#content')
  const button = name => view.getByRole('button', { name, exact: true })
  for (const role of ['Main', 'Worker']) {
    if (role === 'Worker') {
      await view.getByText(role, { exact: true }).click()
      await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
    }
    await button('Открыть map').click()
    await button('experience:repeat').waitFor()
    assert.equal((await view.innerText()).split('· Check').length, 3)
    assert.equal(await button('· Check').count(), 0)
    const distinct = button(/^[a-z]+\d* Read$/)
    assert.equal(await distinct.count(), 2)
    await distinct.last().click()
    await view.getByText('Fourth.', { exact: true }).waitFor()
    assert.doesNotMatch(await view.innerText(), /Third\./)
    await view.locator('.back').click()
  }
})

test('saving a new H1 inside an addressed topic never expands the next edit into a sibling', async () => {
  const { cwd, page, url } = await workspace()
  await mkdir(join(cwd, '.shift/knowledge'))
  const file = join(cwd, '.shift/knowledge/runbook-deploy.md')
  const sibling = '## Rollback\n\nUndo.\n'
  await writeFixture(file, '---\nkind: runbook\nabout: Release checks\n---\n\n## Deploy\n\nShip.\n\n' + sibling)
  await writeFixture(join(cwd, 'manual.md'), '# Instructions')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md"]\n')
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  const view = page.locator('#content')
  await view.getByRole('button', { name: 'Открыть map' }).click()
  await view.getByRole('button', { name: /^[a-z]+\d* Deploy$/ }).click()
  const field = view.locator('[name=record]')
  await field.locator('h2').click()
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Control+Home')
  await page.keyboard.type('# ')
  await field.locator('h1', { hasText: 'Deploy' }).waitFor()
  await field.locator('p').first().click()
  await page.keyboard.type('## Deploy')
  await field.locator('h2', { hasText: 'Deploy' }).waitFor()
  await saveRecord(page)
  assert.doesNotMatch(await field.innerText(), /Undo\./)
  await field.getByText('Ship.', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' Updated.')
  await saveRecord(page)
  const saved = await readFixture(file)
  assert.match(saved, /# Deploy\s+## Deploy\s+Ship\. Updated\./)
  assert.ok(saved.endsWith(sibling))
  assert.doesNotMatch(await field.innerText(), /Undo\./)
})

test('an old topic address cannot open a new file title that inherited its heading path', async () => {
  const { cwd, page, url } = await workspace()
  await mkdir(join(cwd, '.shift/knowledge'))
  const file = join(cwd, '.shift/knowledge/experience-deploy.md')
  const body = '## Deploy\n\nShip.\n\n## Rollback\n\nUndo.'
  await writeFixture(file, body)
  await writeFixture(join(cwd, 'manual.md'), '# Instructions')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md"]\n')
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  const view = page.locator('#content')
  await view.getByRole('button', { name: 'Открыть map' }).click()
  const topic = view.getByRole('button', { name: /^[a-z]+\d* Deploy$/ })
  await topic.waitFor()
  await writeFixture(file, '# Deploy\n\n' + body)
  const response = page.waitForResponse(r => r.url().includes('document?id=') && r.url().includes('&view=edit'))
  await topic.click()
  const stale = await response
  assert.equal(stale.status(), 400)
  const request = new URL(stale.url())
  request.searchParams.delete('view')
  assert.equal((await fetch(request)).status, 400)
  request.searchParams.set('view', 'worker')
  assert.equal((await fetch(request)).status, 400)
  assert.doesNotMatch(await view.innerText(), /Undo\./)
})

test('session map rejects retired file numbers for both roles', async () => {
  const { cwd, page, run, url } = await workspace()
  const shared = '.shift/knowledge/experience-shared.md'
  const hidden = '.shift/knowledge/experience-hidden.md'
  await mkdir(join(cwd, '.shift/knowledge'))
  await mkdir(join(cwd, 'docs'))
  await writeFixture(join(cwd, 'docs/release.md'), '## Publish\nProcedure')
  await writeFixture(join(cwd, '.shift/settings.toml'), `schema_version = 4\n[docs]\nsources=["docs"]\n`)
  const removeTopic = async name => {
    const db = join(cwd, '.shift/history.db')
    const { revision } = (await archiveCall(db, { action: 'working-list' }))[name]
    await archiveCall(db, { action: 'working-delete', file: name, revision })
  }
  await writeFixture(join(cwd, hidden), '# Internal\n\n## Check\n\nPrivate detail.\n\n## Other\n\nNot selected.')
  const body = '# Shared\n\n## Start\n\nOriginal.\n\n### Restart\n\nNested entry.\n\n## Start → Restart\n\nUnique topic.'
  await writeFixture(join(cwd, shared), body)
  await writeFixture(join(cwd, '.shift/knowledge/runbook-publish.md'), '## Release\n\nBegin here.')
  run('link', 'experience:hidden', 'Check', 'runbook:publish', 'Release')
  run('link', 'experience:shared', 'Start → Restart', 'runbook:publish', 'Release')
  await page.goto(url)
  await page.locator('[data-page=sizes]').click()
  const view = page.locator('#content')
  const click = name => view.getByRole('button', { name, exact: true }).click()
  const open = async label => {
    await click('Открыть map')
    const response = page.waitForResponse(r => r.url().includes('document?id=') && r.url().includes('&address='))
    await click(label)
    return new URL((await response).url())
  }
  for (const label of [/^[a-z]+\d* Check$/, '↳ experience:hidden → Check']) {
    const target = await open(label)
    await view.getByText('Private detail.', { exact: true }).waitFor()
    assert.doesNotMatch(await view.innerText(), /Not selected/)
    target.searchParams.set('view', 'worker')
    assert.equal((await fetch(target)).status, 200)
    await view.locator('.back').click()
  }
  // Keep the original map open. Only another main map sees the deletion,
  // not an attempted read of the missing record or a background observer.
  await click('Открыть map')
  const old = view.getByRole('button', { name: 'experience:hidden', exact: true })
  await old.waitFor()
  await removeTopic('experience:hidden')
  const second = await page.context().browser().newPage()
  await second.goto(url)
  await second.locator('[data-page=sizes]').click()
  await second.getByRole('button', { name: 'Открыть map', exact: true }).click()
  await second.locator('#content').getByRole('button', { name: 'experience:shared', exact: true }).waitFor()
  assert.doesNotMatch(await second.locator('#content').innerText(), /experience:hidden/)
  await second.close()
  await writeFixture(join(cwd, hidden), '# Internal\n\n## Check\n\nReplacement.')
  const retired = page.waitForResponse(r => r.url().includes('document?id=') && r.url().includes('&view=edit'))
  await old.click()
  assert.equal((await retired).status(), 400)
  assert.doesNotMatch(await view.innerText(), /Replacement/)
  await view.locator('.back').click()
  const fallback = []
  for (const label of ['· Start → Restart', '↳ experience:shared → Start → Restart']) {
    const target = await open(label)
    await view.getByText('Unique topic.', { exact: true }).waitFor()
    assert.doesNotMatch(await view.innerText(), /Nested entry/)
    fallback.push(target)
    await view.locator('.back').click()
  }
  const main = await open('experience:shared')
  await view.getByText('Original.', { exact: true }).waitFor()
  await view.locator('.back').click()
  await view.getByText('Worker', { exact: true }).click()
  await view.getByText('Воркер получает общие записи без продолжения сдвига.').waitFor()
  await click('Открыть map')
  await view.getByRole('button', { name: 'experience:shared', exact: true }).waitFor()
  assert.doesNotMatch(await view.innerText(), /Private detail/)
  const worker = new URL(main)
  worker.searchParams.set('view', 'worker')
  assert.equal((await fetch(worker)).status, 200)
  await removeTopic('experience:shared')
  assert.equal((await fetch(worker)).status, 400)
  await writeFixture(join(cwd, shared), body.replace('Unique topic.', 'Replacement.'))
  for (const target of fallback) {
    assert.equal((await fetch(target)).status, 400)
    target.searchParams.set('view', 'worker')
    assert.equal((await fetch(target)).status, 400)
  }
  const stale = page.waitForResponse(r => r.url() === worker.href)
  await click('experience:shared')
  assert.equal((await stale).status(), 400)
  assert.equal((await fetch(main)).status, 400)
  assert.doesNotMatch(await view.innerText(), /Replacement/)
})

test('letter estimates open the last completion and handle archived letters expiring while the report is visible', async () => {
  const { page, url, cwd } = await workspace()
  const db = join(cwd, '.shift/history.db')
  const add = key => archiveCall(db, { action: 'begin', key, about: key, files: { board: 'BOARD', letter: key } })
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
