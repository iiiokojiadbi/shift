import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFixture, writeFixture } from '../../../core/test/project-fixture.ts'
import { archiveCall } from '../../../storage/archive.mjs'
import { test, workspace } from './fixture.mjs'

test('web labels distinguish knowledge from files without changing saved targets or captured text', async () => {
  const { cwd, page, url, run } = await workspace()
  const entries = ['experience-checks', 'experience-testing', 'experience-tools', 'mechanism-adapter']
  const path = name => `.shift/knowledge/${name}.md`
  await mkdir(join(cwd, '.shift/knowledge'))
  for (const name of entries) await writeFixture(join(cwd, path(name)), `# ${name}\n\n## Checks\n\nDetails for ${name}.`)
  await writeFixture(join(cwd, 'guide.md'), '# Guide')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["guide.md"]')
  const task = run('case', 'create', 'Reference')
  const read = { id: 'c-1', session: 'current', role: 'main', kind: 'read', path: path('experience-tools'), text: 'Saved guide.md' }
  await page.route('**/contexts*', route => route.fulfill({ json: route.request().url().includes('?') ? read : [read] }))
  await page.goto(url)
  const view = page.locator('#content')
  const button = name => view.getByRole('button', { name, exact: true })
  const go = key => page.locator(`[data-page="${key}"]`).click()
  await go('map')
  for (const label of ['adapter', 'checks', 'testing', 'tools', 'guide.md']) await button(label).waitFor()
  assert.doesNotMatch(await view.innerText(), /\.shift\/knowledge\//)
  const nav = page.locator(`#nav [data-document="${path('mechanism-adapter')}"]`)
  assert.equal(await nav.textContent(), 'adapter')
  assert.equal(await nav.getAttribute('title'), 'mechanism:adapter')
  await button('adapter').click()
  await view.getByText('Details for mechanism-adapter.', { exact: true }).waitFor()
  assert.equal(await view.locator('.detail-nav small').innerText(), 'mechanism:adapter')
  await go('sizes')
  for (const label of ['map', 'Карта документации и знаний', 'Механизмы']) await button(label).click()
  await button('Открыть adapter').click()
  await view.getByText('Details for mechanism-adapter.', { exact: true }).waitFor()
  await go('journal')
  await view.locator('.entry.context', { hasText: 'experience:tools' }).click()
  await view.getByText('experience:tools', { exact: true }).waitFor()
  assert.equal(await view.locator('article').innerText(), read.text)
  await go('cases')
  await page.locator('.card').click()
  await page.locator('[contenteditable=true][name=description]').click()
  await page.keyboard.type('/doc')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'mechanism:adapter', exact: true }).click()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const saved = run('case', 'show', task.id).description
  assert.ok(saved.includes(`[mechanism:adapter](#doc/${encodeURIComponent(path('mechanism-adapter'))})`))
})

test('a section link can open a sibling heading in the full document', async () => {
  const { page, cwd, url } = await workspace()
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
  await page.locator('[data-page=map]').click()
  await page.getByRole('button', { name: 'Rules', exact: true }).click()
  const link = page.getByRole('link', { name: 'See examples' })
  await link.waitFor()
  assert.equal(await page.getByText('Details').count(), 0)
  await link.click()
  assert.equal(await page.locator('article [data-focus]').textContent(), 'Examples')
  await page.getByRole('link', { name: 'More' }).click()
  await page.locator('article h2[data-focus] + p').filter({ hasText: 'Details' }).waitFor()
})

test('runbooks, experience and mechanisms have independent sidebar icons and previews', async () => {
  const { cwd, page, url } = await workspace()
  const map = ['# Map', '<!-- shift:docs — generated -->', '## Knowledge']
  await mkdir(join(cwd, '.shift/knowledge'))
  for (const [kind, title] of [
    ['runbook', 'Deploy'],
    ['experience', 'Timeouts'],
    ['mechanism', 'Queue'],
  ]) {
    const path = `.shift/knowledge/${kind}-${title.toLowerCase()}.md`
    await writeFixture(join(cwd, path), '# ' + title)
    map.push(`- \`${path}\` — ${title}`)
  }
  await writeFixture(join(cwd, '.shift/map'), [...map, '<!-- /shift:docs -->', ''].join('\n'))
  await page.goto(url)
  const groups = page.locator('#nav .tree-head.category')
  const icons = async () => {
    const paths = await groups.locator('svg:first-child:visible path').evaluateAll(nodes => nodes.map(node => node.getAttribute('d')))
    assert.equal(new Set(paths).size, 3)
    assert.ok(paths.every(Boolean))
  }
  await groups.last().waitFor()
  assert.equal(
    await page
      .locator('#nav')
      .getByText(/^Знания/)
      .count(),
    0,
  )
  assert.deepEqual(await groups.allTextContents(), ['Процедуры (1)', 'Опыт (1)', 'Механизмы (1)'])
  await icons()
  await groups.first().click()
  await groups.last().click()
  await page.locator('button[lang=en]').click()
  assert.deepEqual(await groups.allTextContents(), ['Runbooks (1)', 'Experience (1)', 'Mechanisms (1)'])
  const file = title => page.locator('#nav').getByRole('button', { name: title, exact: true })
  assert.ok(await file('deploy').isVisible())
  assert.ok(await file('queue').isVisible())
  assert.ok(await file('timeouts').isHidden())
  await page.locator('#theme button').last().click()
  await page.locator('#collapse button').click()
  await icons()
  await file('deploy').focus()
  await page.keyboard.press('Tab')
  await file('timeouts').waitFor()
  await page.keyboard.press('Tab')
  assert.ok(await file('timeouts').evaluate(node => node === document.activeElement))
  await page.keyboard.press('Escape')
  assert.ok(await groups.nth(1).evaluate(node => node === document.activeElement))
  await page.setViewportSize({ width: 320, height: 640 })
  await page.locator('#collapse button').click()
  await icons()
  await groups.nth(1).click()
  await file('timeouts').waitFor()
})

test('knowledge has its own navigation and links to a document section without editing Markdown', async () => {
  const { cwd, page, run, url } = await workspace()
  const file = '.shift/knowledge/experience-edits.md',
    document = 'docs/release.md'
  const map = [
    '# Map',
    '<!-- shift:docs — generated -->',
    '## Documents',
    '- `docs/release.md` — Release',
    '',
    '  - Publish\\',
    '    Before publishing.',
    '',
    '## Knowledge',
    '- `.shift/knowledge/experience-edits.md` — Traps',
    '',
    '  - Verify',
    '<!-- /shift:docs -->',
    '',
  ].join('\n')
  await mkdir(join(cwd, 'docs'))
  await mkdir(join(cwd, '.shift/knowledge'))
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["docs"]\n')
  await writeFixture(join(cwd, '.shift/map'), map)
  await writeFixture(join(cwd, document), '## Publish\n\nProcedure')
  await writeFixture(join(cwd, file), '# Traps\n\n## Verify\n\nLocal detail')
  await page.goto(url)
  const button = name => page.getByRole('button', { name, exact: true })
  await page.locator('#nav .tree-head', { hasText: 'Опыт (1)' }).waitFor()
  assert.equal(await page.locator('#nav .category').count(), 1)
  await page.locator('#nav .tree-head', { hasText: 'Документация (1)' }).waitFor()
  await button('Опыт (1)').click()
  assert.equal((await button('edits').boundingBox()).x, (await button('docs').boundingBox()).x)
  await button('edits').click()
  await button('Добавить связь').click()
  await page.locator('[aria-label="Секция"]').click()
  await page.getByRole('option', { name: 'Publish' }).click()
  await button('Связать').click()
  await page.locator('section button', { hasText: 'docs/release.md → Publish' }).click()
  await page.getByText('Procedure', { exact: true }).waitFor()
  await page.locator('section button', { hasText: 'experience:edits → Verify' }).waitFor()
  const link = run('link', 'experience:edits', 'Verify', document, 'Publish')
  assert.deepEqual(run('links', document), [{ ...link, problem: '' }])
  assert.equal(run('document', 'experience:edits'), '# Traps\n\n## Verify\n\nLocal detail')
  assert.equal(await readFixture(join(cwd, '.shift/map')), map)
  const projected = run('map')
  assert.match(projected, /## Knowledge[\s\S]+experience:edits` — Traps[\s\S]+## Documents without descriptions/)
  assert.match(projected, /docs\/release.md`[\s\S]+Publish\n +↳ experience:edits → Verify/)
  await page.locator('[data-page=map]').click()
  await page.locator('article button', { hasText: '↳ experience:edits → Verify' }).click()
  await page.getByText('Local detail', { exact: true }).waitFor()
  await button('Убрать связь').click()
  await button('Убрать связь').waitFor({ state: 'detached' })
  assert.deepEqual(run('links'), [])
  if (process.platform !== 'win32') {
    const invalid = 'docs/Release: notes.md'
    await writeFixture(join(cwd, invalid), '## Publish')
    assert.throws(() => run('link', 'experience:edits', 'Verify', invalid), /Missing or inactive document/)
  }
  const next = run('link', 'experience:edits', 'Verify', document)
  assert.notEqual(next.id, link.id)
  assert.throws(() => run('unlink', link.id), /Revision conflict/)
  assert.match(run('map'), /release.md`\n {2}↳ experience:edits → Verify/)
  await writeFixture(join(cwd, file), '## Verify\n\n### Verify')
  assert.match(run('links')[0].problem, /ambiguous/)
  assert.throws(() => run('link', 'experience:edits', 'Verify', document), /ambiguous/)
  run('unlink', next.id)
})

test('a runbook links to experience and to a mapped document from the same panel', async () => {
  const { cwd, page, run, url } = await workspace()
  const file = '.shift/knowledge/experience-build.md'
  const book = '.shift/knowledge/runbook-build.md'
  const doc = 'docs/build.md'
  const map = [
    '# Map',
    '<!-- shift:docs — generated -->',
    '## Documents',
    '- `docs/build.md` — Build',
    '  - Packaging',
    '## Knowledge',
    '### Runbooks',
    '- `.shift/knowledge/runbook-build.md` — Build steps',
    '  - Check',
    '### Experience',
    '- `.shift/knowledge/experience-build.md` — Checks',
    '  - Cache',
    '<!-- /shift:docs -->',
    '',
  ].join('\n')
  await mkdir(join(cwd, '.shift/knowledge'))
  await mkdir(join(cwd, 'docs'))
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["docs"]\n')
  await writeFixture(join(cwd, '.shift/map'), map)
  await writeFixture(join(cwd, file), '# Checks\n## Cache\nClear cache.\n## Pitfall\nCheck the path.')
  await writeFixture(join(cwd, book), '# Build steps\n## Check\nRun tests.')
  await writeFixture(join(cwd, doc), '## Packaging\nPackaging details.')
  await page.goto(url)
  const button = name => page.getByRole('button', { name, exact: true })
  await button('Процедуры (1)').click()
  await page.locator('[data-document="' + book + '"]').click()
  const connect = async (target, heading) => {
    await button('Добавить связь').click()
    await page.locator('[aria-label="Файл"]').click()
    await page.getByRole('option', { name: target }).click()
    await page.locator('[aria-label="Секция"]').click()
    await page.getByRole('option', { name: heading }).click()
    await button('Связать').click()
    await button('Добавить связь').waitFor()
  }
  await connect('experience:build', 'Check')
  await connect('docs/build.md', 'Packaging')
  const links = run('links', 'runbook:build')
  assert.equal(links.length, 2)
  assert.deepEqual(
    links.map(r => [r.file, r.topic, r.document, r.section, r.problem]),
    [
      ['experience:build', 'Cache', 'runbook:build', 'Check', ''],
      ['runbook:build', 'Check', doc, 'Packaging', ''],
    ],
  )
  assert.equal(run('link', 'experience:build', 'Cache', 'runbook:build', 'Check').id, links[0].id)
  assert.throws(() => run('link', 'runbook:build', 'Check', 'experience:build', 'Cache'), /Link experience/)
  assert.throws(() => run('link', 'experience:build', 'Cache', 'experience:build', 'Cache'), /Link experience/)
  assert.match(run('map'), /Packaging\n {4}↳ runbook:build → Check/)
  assert.match(run('map'), /Check\n {4}↳ experience:build → Cache/)
  await page.locator('section button', { hasText: 'experience:build → Cache' }).click()
  await page.getByText('Clear cache.', { exact: true }).waitFor()
  await page.locator('section button', { hasText: 'runbook:build → Check' }).click()
  await page.getByText('Run tests.', { exact: true }).waitFor()
  await page.locator('section button', { hasText: 'docs/build.md → Packaging' }).click()
  await page.getByText('Packaging details.', { exact: true }).waitFor()
  const pick = async (field, name) => {
    await page.locator(`[aria-label="${field}"]`).click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  await button('Опыт (1)').click()
  await page.locator('[data-document="' + file + '"]').click()
  await page.getByText('Check the path.', { exact: true }).waitFor()
  await button('Добавить связь').click()
  await pick('Файл', 'runbook:build')
  await pick('Тема знания', 'Pitfall')
  await pick('Файл', doc)
  await button('Связать').click()
  await button('Добавить связь').waitFor()
  assert.equal(run('links', 'experience:build').find(row => row.document === doc).topic, 'Pitfall')
  await page.locator('section button', { hasText: doc }).click()
  await page.getByText('Packaging details.', { exact: true }).waitFor()
  await button('Добавить связь').click()
  await pick('Знания', 'runbook:build')
  await pick('Секция', 'Packaging')
  await pick('Знания', 'experience:build')
  await button('Связать').click()
  await button('Добавить связь').waitFor()
  assert.equal(run('links', 'experience:build').find(row => row.document === doc && row.topic === 'Cache').section, 'Packaging')
})

test('a standalone mechanism is visible without a links panel or document sources', async () => {
  const { cwd, page, run, url } = await workspace()
  const path = '.shift/knowledge/mechanism-queue.md'
  const map = [
    '# Map',
    '<!-- shift:docs — generated -->',
    '## Documents',
    '- `docs/old.md` — Stale guide',
    '## Knowledge',
    '### Mechanisms',
    '- `.shift/knowledge/mechanism-queue.md` — Retries — How the queue drains',
    '<!-- /shift:docs -->',
  ].join('\n')
  await mkdir(join(cwd, '.shift/knowledge'))
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = []\n')
  await writeFixture(join(cwd, '.shift/map'), map)
  await writeFixture(join(cwd, 'queue.ts'), 'send()')
  const text =
    '---\nkind: mechanism\nabout: How the queue drains\n---\n# Retries\n## Entry points\n- `queue.ts` — delivery\n## Flow\nWait for confirmation.\n## Verification\nExpect one message.'
  await writeFixture(join(cwd, path), text)
  const revision = JSON.parse(
    execFileSync(process.execPath, [fileURLToPath(new URL('../../../storage/cli.mjs', import.meta.url)), join(cwd, '.shift/history.db')], {
      input: JSON.stringify({ action: 'working-list' }),
    }),
  )['mechanism:queue'].revision
  const tool = (action, key) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL('../../../storage/cli.mjs', import.meta.url)), join(cwd, '.shift/history.db')],
        { input: JSON.stringify({ action, file: 'mechanism:queue', revision, text, sources: ['queue.ts'], key }) },
      ),
    )
  const open = async () => {
    await page.goto(url)
    const button = name => page.getByRole('button', { name, exact: true })
    if (!(await button('queue').isVisible())) await button('Механизмы (1)').click()
    await button('queue').click()
    await page.getByText('Wait for confirmation.').waitFor()
    assert.equal(await button('Добавить связь').count(), 0)
    assert.equal(await button('Stale guide').count(), 0)
  }
  await open()
  await page.getByText('Описание не проверено').waitFor()
  assert.throws(() => run('link', 'mechanism:queue', 'Flow', 'docs/old.md'), /standalone/)
  tool('mechanism-confirm', tool('mechanism-inspect').token)
  await open()
  await page.getByText(/Выбранные файлы совпадают/).waitFor()
  await writeFixture(join(cwd, 'queue.ts'), 'sendTwice()')
  await open()
  await page.getByText(/Изменились: queue.ts/).waitFor()
})

test('Shadow Docs opens a unique heading path and keeps private hints outside the document', async () => {
  const { page, cwd, url } = await workspace()
  const file = 'manual.md'
  const source = '# Auth\n## Users\n### Refresh\nUser guide\n## Devices\n### Refresh\nDevice guide\n\n# Next\n'
  await writeFixture(join(cwd, file), source)
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["manual.md"]')
  const call = request => archiveCall(join(cwd, '.shift/history.db'), request)
  const { revision } = (await call({ action: 'shadow-inspect', file, prepare: true })).prepared
  await call({ action: 'shadow-write', file, revision, section: 'Auth → Users → Refresh', text: 'Check rotation' })
  await call({
    action: 'shadow-write',
    file,
    revision: (await call({ action: 'shadow-inspect', file, prepare: true })).prepared.revision,
    section: 'Virtual range',
    lines: '7-8',
    text: 'Device help',
  })
  await page.goto(url)
  await page.locator('[data-page=map]').click()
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
  assert.equal(await hints.locator('button strong').innerText(), 'Refresh')
  assert.match(await hints.innerText(), /Users/)
  assert.doesNotMatch(await hints.innerText(), /Device help/)
  assert.ok((await hints.boundingBox()).x > (await page.locator('article').boundingBox()).x)
  await hints.getByText('Check rotation').click()
  await page.locator('article button[aria-pressed="true"]').waitFor()
  assert.ok(await page.getByRole('button', { name: /^(Save|Сохранить)$/ }).isDisabled())
  assert.doesNotMatch(await hints.innerText(), /Auth →|Users →/)
  assert.doesNotMatch(await page.locator('article').innerText(), /Check rotation/)
  await page.goto(url)
  await page.locator('[data-page=map]').click()
  await page.getByRole('button', { name: 'Virtual range', exact: true }).click()
  await page.locator('article').getByText('Device guide').waitFor()
  await hints.getByText('Device help').click()
  await page.locator('article button[aria-pressed="true"]').waitFor()
  assert.equal(await page.locator('article').getByText('User guide').count(), 0)
  assert.doesNotMatch(await page.locator('article').innerText(), /Refresh|Device help/)
  assert.equal(await readFile(join(cwd, file), 'utf8'), source)
})

test('Shadow Docs edits MDX source and TXT ranges without interpreting syntax', async () => {
  const { page, cwd, url } = await workspace()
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
  await page.locator('[data-page=map]').click()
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
    await page.locator('[data-page=map]').click()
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

test('Always opens in the sidebar and Shadow warnings filter only mapped sources', async () => {
  const { page, cwd, url } = await workspace()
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
  await page.locator('#project-topics').getByRole('button', { name: 'data.xml', exact: true }).click({ timeout: 5000 })
  assert.equal(await page.locator('article pre').textContent({ timeout: 5000 }), '<Card>Private text</Card>')
  const item = page.locator('#project-topics').getByRole('button', { name: 'extra.txt', exact: true })
  await item.click({ timeout: 5000 })
  const field = page.locator('article textarea')
  assert.equal(await field.inputValue({ timeout: 5000 }), '# Plain\nDo not parse')
  await field.fill('Keep me')
  const response = page.waitForResponse(r => r.url().includes('/document?') && r.request().method() !== 'GET')
  await field.press('Control+Enter')
  assert.ok((await response).ok())
  assert.equal(await readFile(join(cwd, 'extra.txt'), 'utf8'), 'Keep me')
  await page.locator('[data-page=sizes]').click()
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
  await call({ action: 'shadow-write', revision, section: 'Guide → Setup', text: 'pinned:' })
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

test('the section picker keeps a literal trailing backslash before a related topic', async () => {
  const { page, run, url, cwd } = await workspace()
  const record = '.shift/knowledge/experience-drive.md'
  await mkdir(join(cwd, '.shift/knowledge'))
  await writeFixture(join(cwd, record), '# Drives\n\n## Root\n\nCheck the drive.')
  await writeFixture(join(cwd, 'guide.md'), '## C:\n\nFirst.\n\n## C:\\\n\nSecond.')
  await writeFixture(join(cwd, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]')
  run('link', 'experience:drive', 'Root', 'guide.md', 'C:\\')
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
  const { page, cwd, url, run } = await workspace()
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
  await page.locator('[data-page=code]').click()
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
