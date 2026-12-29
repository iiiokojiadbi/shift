import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFixture } from '../../../core/test/project-fixture.ts'
import { archiveCall } from '../../../storage/archive.mjs'
import { test, workspace } from './fixture.mjs'

test('a free annotation opens from its one map entry and the canvas, with no copy of its places', async () => {
  const { page, url, cwd } = await workspace({ section: 'map' })
  const input = {
    id: 'new',
    places: [],
    detach: [],
    settings: 'schema_version = 4',
    replacement: '# Retry\n\nCheck the receipt.\n\n## More\n\nPrivate details.',
  }
  const call = request => archiveCall(join(cwd, '.shift/history.db'), request)
  const preview = await call({ ...input, action: 'annotation-preview' })
  await call({ ...input, action: 'annotation-save', revision: preview.revision })
  await page.goto(url)
  const content = page.locator('#content')
  const open = content.getByRole('button', { name: '#1', exact: true })
  await open.waitFor()
  assert.equal(await open.count(), 1)
  assert.doesNotMatch(await content.innerText(), /Private details/)
  await open.click()
  await content.getByText('Private details.', { exact: true }).waitFor()
  await page.locator('#back-to-canvas').click()
  const note = page.locator('[data-column=notes] button').filter({ hasText: 'Retry' })
  await note.waitFor()
  assert.equal(await note.count(), 1)
  await note.click()
  await page.locator('[data-preview]').getByText('Private details.', { exact: true }).waitFor()
})

test('a section link can open a sibling heading in the full document', async () => {
  const { page, cwd, url } = await workspace({ section: 'map' })
  await mkdir(join(cwd, 'docs'))
  await writeFixture(
    join(cwd, 'docs/guide.md'),
    '## Rules\n\n[See examples](#examples)\n\n## Examples\n\n[More](#examples-1)\n\n## Examples\n\nDetails',
  )
  await writeFixture(
    join(cwd, '.shift/map'),
    '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n\n  - Rules\n<!-- /shift:docs -->\n',
  )
  await page.goto(url)
  await page.getByRole('button', { name: 'Rules', exact: true }).click()
  const link = page.getByRole('link', { name: 'See examples' })
  await link.waitFor()
  assert.equal(await page.getByText('Details').count(), 0)
  await link.click()
  assert.equal(await page.locator('article [data-focus]').textContent(), 'Examples')
  await page.getByRole('link', { name: 'More' }).click()
  await page.locator('article h2[data-focus] + p').filter({ hasText: 'Details' }).waitFor()
})

test('Shadow Docs opens a unique heading path and keeps private hints outside the document', async () => {
  const { page, cwd, url } = await workspace({ section: 'map' })
  const file = 'manual.md'
  const source = '# Auth\n## Users\n### Refresh\nUser guide\n## Devices\n### Refresh\nDevice guide\n\n# Next\n'
  await writeFixture(join(cwd, file), source)
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["manual.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), request)
  const { revision } = (await call({ action: 'shadow-inspect', file, prepare: true })).prepared
  await call({ action: 'shadow-write', file, revision, section: 'Rotation', lines: '4', text: 'Check rotation' })
  await call({
    action: 'shadow-write',
    file,
    revision: (await call({ action: 'shadow-inspect', file, prepare: true })).prepared.revision,
    section: 'Virtual range',
    lines: '7-8',
    text: 'Device help',
  })
  await page.goto(url)
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true })
  await refresh.first().waitFor()
  assert.equal(await refresh.count(), 2)
  await page
    .locator('li')
    .filter({ has: page.getByRole('button', { name: 'Users', exact: true }) })
    .last()
    .getByRole('button', { name: 'Refresh', exact: true })
    .click()
  await page.locator('article').getByText('User guide').waitFor()
  assert.equal(await page.locator('article').getByText('Device guide').count(), 0)
  await page
    .locator('[data-shadow-hints]')
    .getByText(/Check rotation/)
    .waitFor()
  const hints = page.locator('[data-shadow-hints]')
  assert.equal(await hints.locator('button strong').innerText(), 'Rotation')
  assert.match(await hints.innerText(), /Users/)
  assert.doesNotMatch(await hints.innerText(), /Device help/)
  assert.ok((await hints.boundingBox()).x > (await page.locator('article').boundingBox()).x)
  await hints.getByText('Check rotation').click()
  await page.locator('article button[aria-pressed="true"]').waitFor()
  assert.ok(await page.getByRole('button', { name: /^(Save|Сохранить)$/ }).isDisabled())
  assert.doesNotMatch(await hints.innerText(), /Auth →|Users →/)
  assert.doesNotMatch(await page.locator('article').innerText(), /Check rotation/)
  await page.goto(url)
  await page.getByRole('button', { name: 'Virtual range', exact: true }).click()
  await page.locator('article').getByText('Device guide').waitFor()
  await hints.getByText('Device help').click()
  await page.locator('article button[aria-pressed="true"]').waitFor()
  assert.equal(await page.locator('article').getByText('User guide').count(), 0)
  assert.doesNotMatch(await page.locator('article').innerText(), /Refresh|Device help/)
  assert.equal(await readFile(join(cwd, file), 'utf8'), source)
})

test('Shadow Docs edits MDX source and TXT ranges without interpreting syntax', async () => {
  const { page, cwd, url } = await workspace({ section: 'map' })
  const mdx = 'import Card from "./card.jsx"\r\n\r\n## Example\r\n<Card label={1 + 2} />\n<Card label={1 + 2} />\r\n## Next\r\nKeep\r\n'
  const txt = '# Literal\rMore\r\n  Body  \r\nEnd\r\n'
  await writeFixture(join(cwd, 'page.mdx'), mdx)
  await writeFixture(join(cwd, 'manual.txt'), txt)
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["page.mdx", "manual.txt"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file: 'manual.txt', ...request })
  const { revision } = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  const note = 'See body and compare the literal text in the second line with the original manual.'
  await call({ action: 'shadow-write', revision, section: 'Instructions', lines: '2', text: note })
  await page.goto(url)
  await page.locator('article').getByRole('button', { name: 'manual.txt', exact: true }).click()
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('[data-annotated][data-narrow] [aria-expanded=false]').click()
  const preview = page.locator('[data-shadow-hints]').getByText(note)
  await preview.waitFor()
  assert.ok(
    await preview.evaluate(el => el.scrollWidth === el.clientWidth && el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight)),
  )
  await preview.click()
  assert.equal(await page.locator('article textarea').evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), '  Body  ')
  await page.setViewportSize({ width: 1280, height: 720 })
  for (const [file, title, expected, before, after] of [
    ['page.mdx', 'Example', mdx, '1 + 2', '2 + 3'],
    ['manual.txt', 'Instructions', txt, 'Body', 'Details'],
  ]) {
    await page.goto(url)
    await page.getByRole('button', { name: title, exact: true }).click()
    const field = page.locator('article textarea')
    const value = await field.inputValue()
    if (file.endsWith('.txt')) {
      await page.locator('[data-shadow-hints]').getByText(note).click()
      assert.equal(await field.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), value)
    }
    assert.ok(value.includes(before))
    assert.doesNotMatch(value, /Next|Literal|import Card/)
    await field.fill(value.replace(before, after))
    await field.fill(value)
    const save = page.getByRole('button', { name: /^(Save|Сохранить)$/ })
    assert.ok(await save.isDisabled())
    await field.fill(value.replace(before, after))
    const response = page.waitForResponse(r => r.url().includes('/document?') && r.request().method() !== 'GET')
    await field.press('Control+Enter')
    assert.ok((await response).ok())
    assert.equal(await readFile(join(cwd, file), 'utf8'), expected.replace(before, after))
    if (file.endsWith('.txt')) {
      await page.locator('[data-shadow-hints] [data-review]').waitFor()
      await page
        .locator('[data-shadow-hints]')
        .getByText(/(review|проверк)/)
        .waitFor()
    }
  }
})

test('Always opens on the canvas and Shadow warnings filter only mapped sources', async () => {
  const { page, cwd, url } = await workspace({ section: 'home' })
  await writeFixture(join(cwd, 'extra.txt'), '# Plain\nDo not parse')
  await writeFixture(join(cwd, 'data.xml'), '<Card>Private text</Card>')
  await writeFixture(join(cwd, 'source.mdx'), '<Card>Visible text</Card>')
  await writeFixture(
    join(cwd, 'page.md'),
    '# Title\n<!-- toc -->\n- Old\n<!-- /toc -->\n## Current\n[secret](#doc/extra.txt) [source](#doc/source.mdx)',
  )
  await writeFixture(
    join(cwd, '.shift/settings.toml'),
    'schema_version = 4\n[files]\nalways=["extra.txt","data.xml"]\n[docs]\nsources=["extra.txt","page.md","source.mdx"]\ntoc=true\nmax_lines=4',
  )
  await page.goto(url)
  const root = new URL(url)
  const api = root.origin + '/api/project/' + root.searchParams.get('project') + '/'
  assert.equal((await fetch(api + 'document?id=extra.txt&view=worker')).status, 400)
  for (const endpoint of ['map?view=worker', 'sizes?id=worker'])
    assert.doesNotMatch(await (await fetch(api + endpoint)).text(), /extra.txt|Do not parse/)
  const files = page.locator('[data-column=files]')
  const open = async path => {
    await files.getByText(path, { exact: true }).click()
    await page.getByRole('button', { name: 'Открыть полностью' }).click()
    await page.locator('.detail-nav').waitFor()
  }
  await open('data.xml')
  assert.equal(await page.locator('article pre').textContent({ timeout: 5000 }), '<Card>Private text</Card>')
  await page.locator('.back').click()
  await open('extra.txt')
  const field = page.locator('article textarea')
  assert.equal(await field.inputValue({ timeout: 5000 }), '# Plain\nDo not parse')
  await field.fill('Keep me')
  const response = page.waitForResponse(r => r.url().includes('/document?') && r.request().method() !== 'GET')
  await field.press('Control+Enter')
  assert.ok((await response).ok())
  assert.equal(await readFile(join(cwd, 'extra.txt'), 'utf8'), 'Keep me')
  await page.locator('.back').click()
  await page.locator('[data-report=sizes]').click()
  for (const key of ['sizeOver', 'sizeToc', 'sizeMissingDescription']) {
    await page.locator('[data-filter=' + key + ']').click()
    const list = await page.locator('[data-budget] ul').innerText()
    assert.match(list, /page.md/)
    assert.doesNotMatch(list, /extra.txt/)
  }
  const view = page.locator('#content')
  await view.getByText('Worker', { exact: true }).click()
  await view.locator('[data-filter=sizeToc]').click()
  await view.locator('[data-budget] ul').getByText('page.md', { exact: true }).click()
  const denied = page.waitForResponse(r => r.url().includes('document?id=extra.txt&view=worker'), { timeout: 5000 })
  await view.getByText('secret', { exact: true }).click({ timeout: 5000 })
  assert.equal((await denied).status(), 400)
  assert.doesNotMatch(await view.textContent(), /Keep me/)
  await view.getByText('source', { exact: true }).click({ timeout: 5000 })
  assert.equal(await view.locator('article pre').textContent({ timeout: 5000 }), '<Card>Visible text</Card>')
  assert.equal(await view.locator('textarea,[contenteditable=true]').count(), 0)
})

test('the section picker saves the full Shadow path even when a hint looks like a pin', async () => {
  const { page, run, url, cwd } = await workspace()
  const file = 'guide.md'
  await writeFixture(join(cwd, file), '# Guide\n## Setup\nStart here.')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["guide.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), { file, ...request })
  const { revision } = (await call({ action: 'shadow-inspect', prepare: true })).prepared
  await call({ action: 'shadow-write', revision, section: 'Procedure', lines: '3', text: 'pinned:' })
  const row = run('case', 'create', 'Setup link')
  await page.goto(url)
  await page.locator('.card').click()
  await page.locator('[contenteditable=true][name=description]').click()
  await page.keyboard.type('/section')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Guide → Setup · guide.md', exact: true }).click()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.ok(run('case', 'show', row.id).description.includes('#doc/guide.md/' + encodeURIComponent('Guide → Setup') + ')'))
})

test('the section picker keeps a literal trailing backslash in a document', async () => {
  const { page, run, url, cwd } = await workspace()
  await writeFixture(join(cwd, 'guide.md'), '## C:\n\nFirst.\n\n## C:\\\n\nSecond.')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]')
  const row = run('case', 'create', 'Drive root')
  await page.goto(url)
  await page.locator('.card').click()
  await page.locator('[contenteditable=true][name=description]').click()
  await page.keyboard.type('/section')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'C:\\ · guide.md', exact: true }).click()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.ok(run('case', 'show', row.id).description.includes('#doc/guide.md/' + encodeURIComponent('C:\\') + ')'))
})

test('Shadow Code opens only the verified selection with its explanation and checks old links again', async () => {
  const { page, cwd, url, run } = await workspace({ section: 'home' })
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]')
  await writeFixture(join(cwd, 'guide.md'), '# Delivery\n\n## Retries\n\nStop retrying after a receipt.\n\n## Storage\nUnrelated topic')
  const source = join(cwd, 'deliver.ts')
  const declaration = 'export function shouldRetry(received: boolean) {\n  return !received\n}'
  const code = 'const adjacent = 1; ' + declaration + '; const hidden = 42'
  await writeFixture(source, code)
  const target = { path: 'deliver.ts', symbol: 'shouldRetry', focus: true }
  await writeFixture(join(cwd, 'example.ts'), 'export function demo(){return 1}')
  await writeFixture(join(cwd, 'trace.txt'), 'Before\nFollow the accepted message here.\nAfter')
  const binding = {
    path: 'guide.md',
    section: 'Delivery → Retries',
    reason: 'Verified retry behavior.',
    sources: [
      target,
      { path: 'example.ts', symbol: 'demo', focus: true, routeOnly: true, note: 'Reproduce a retry' },
      { path: 'trace.txt', lines: '2', focus: true, routeOnly: true },
    ],
  }
  await writeFixture(join(cwd, 'binding.json'), JSON.stringify(binding))
  const args = ['source', '--from', 'binding.json']
  run(...args, '--revision', run(...args).revision)
  const endpoint = new URL('/api/project/' + new URL(url).searchParams.get('project') + '/code', url)
  const get = async key => (await page.request.get(endpoint.href + (key ? '?id=' + key : ''))).json()
  const [link] = await get()
  assert.equal(link.excerpt, undefined)
  assert.equal(await get('deliver.ts'), null)
  assert.equal((await get(link.point)).excerpt.snippet, declaration)
  await page.goto(url)
  await page.locator('[data-page=code]').click()
  const route = page
    .locator('span')
    .filter({ has: page.getByText(/example\.ts · demo/, { exact: false }) })
    .filter({ hasText: 'Reproduce a retry' })
    .last()
  await route.getByText(/Только для навигации/).waitFor()
  assert.equal(await page.getByRole('button', { name: /example.ts/ }).count(), 0)
  await page.getByText('trace.txt · L2').waitFor()
  await writeFixture(join(cwd, 'trace.txt'), 'A different file')
  await writeFixture(join(cwd, 'example.ts'), 'export const other=0')
  await page.reload()
  await route.getByText(/Переход недоступен/).waitFor()
  await page.getByText('trace.txt · ранее L2').waitFor()
  assert.equal((await get())[2].point, undefined)
  assert.equal((await get())[0].state, 'match')
  assert.match(await route.innerText(), /Reproduce a retry/)
  assert.doesNotMatch(await route.innerText(), /Проверьте привязку/)
  const row = page.getByRole('button', { name: /deliver.ts/ })
  const dialog = page.getByRole('dialog')
  await row.press('Enter')
  await dialog.waitFor()
  assert.equal(await dialog.locator('code').first().textContent(), declaration)
  assert.match(await dialog.innerText(), /Stop retrying after a receipt/)
  assert.doesNotMatch(await dialog.innerText(), /Unrelated topic|adjacent|hidden/)
  assert.equal(await dialog.locator('[contenteditable],textarea').count(), 0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await row.evaluate(node => node === document.activeElement), true)
  await page.setViewportSize({ width: 320, height: 568 })
  await writeFixture(source, '\n' + code)
  await row.click()
  await dialog.getByText(/Строки сместились/).waitFor()
  assert.match(await dialog.innerText(), /L2-4/)
  await dialog.getByText('Открыть запись').click()
  await page.locator('#content [contenteditable=true]').first().waitFor()
  await dialog.waitFor({ state: 'hidden' })
  await row.waitFor()
  await row.click()
  await dialog.waitFor()
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth))
  const close = dialog.getByRole('button', { name: 'Закрыть' })
  assert.ok(await close.evaluate(node => node.offsetHeight >= 44 && node.offsetWidth >= 44))
  assert.equal(await dialog.getByText('Открыть запись').count(), 0)
  await dialog.locator('pre').focus()
  assert.ok(await dialog.locator('pre').evaluate(node => node.scrollWidth > node.clientWidth))
  await close.click()
  await writeFixture(source, code.replace('!received', 'received'))
  assert.equal(await get(link.point), null)
  await row.click()
  await row.getByText(/Проверьте привязку/).waitFor()
  assert.equal(await row.isDisabled(), true)
  assert.doesNotMatch(await row.innerText(), /L1/)
  assert.equal(await dialog.count(), 0)
})
